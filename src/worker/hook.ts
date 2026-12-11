// Replaces fetch inside the player worker to rewrite playlists that contain ads.

import type { Config } from '../config.ts';
import { createLogger } from '../log.ts';
import { isAdSwapMessage, type GqlHeaders, type HeadersMessage, type WorkerEvent } from '../messages.ts';
import { createBackupFinder, type StreamInfo } from './backup.ts';
import { buildAvcMaster, hasAds, isHevc, parseMasterPlaylist, stripAds } from './playlist.ts';

/** The parts of the worker global scope the hook uses. */
export interface WorkerScope {
    fetch: typeof fetch;
    postMessage(message: unknown): void;
    addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

// Twitch uses both /api/channel/hls/ and /api/v2/channel/hls/.
const MASTER_PLAYLIST_RE = /usher\.ttvnw\.net\/api\/(?:v2\/)?channel\/hls\/([^/.?]+)\.m3u8/;

function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

function textResponse(res: Response, text: string): Response {
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(text, { status: res.status, statusText: res.statusText, headers });
}

/** Per-channel state that outlives a master playlist, which the player fetches again on every reload. */
interface ChannelState {
    info: StreamInfo;
    /** The master with HEVC variants pointing to H.264 ones (`buildAvcMaster`), if it mixes both. */
    avcMaster: string | null;
    /** Whether master playlist requests are answered with `avcMaster`. */
    useAvcMaster: boolean;
    /** Whether a backup stream was spliced in during the current ad break. */
    swapped: boolean;
}

export function installWorkerHook(scope: WorkerScope, config: Config): void {
    const realFetch = scope.fetch.bind(scope);
    const log = createLogger('[AdSwap/worker]', config.debug);
    const channels = new Map<string, ChannelState>();
    const channelByMediaUrl = new Map<string, string>();
    let gqlHeaders: GqlHeaders = {};

    const notify = (event: WorkerEvent) => scope.postMessage(event);
    const findCleanPlaylist = createBackupFinder({ config, fetch: realFetch, getHeaders: () => gqlHeaders, log });

    // Registered before Twitch's own listener, so our messages never reach it.
    scope.addEventListener('message', (event) => {
        if (!isAdSwapMessage(event.data)) return;
        event.stopImmediatePropagation();
        if (event.data.__adswap === 'headers') gqlHeaders = (event.data as HeadersMessage).headers;
    });

    function registerMaster(url: string, channel: string, text: string): string {
        // The player moved to this channel: the others are no longer played, so their ad breaks would never see
        // an ad-free playlist again. End them now (no reload: the player is busy with the new channel).
        for (const other of channels.values()) {
            if (other.info.channel === channel || !other.info.inAd) continue;
            other.info.inAd = false;
            other.info.backupVariants.clear();
            other.swapped = false;
            other.useAvcMaster = false;
            notify({ __adswap: 'ad-end', channel: other.info.channel });
        }
        const previous = channels.get(channel);
        const info: StreamInfo = {
            channel,
            masterUrl: url,
            variants: parseMasterPlaylist(text),
            backupVariants: new Map(),
            // A reload in the middle of an ad break must not lose track of it.
            lastGoodPlayer: previous?.info.lastGoodPlayer ?? null,
            inAd: previous?.info.inAd ?? false,
        };
        const state: ChannelState = {
            info,
            avcMaster: buildAvcMaster(text),
            useAvcMaster: previous?.useAvcMaster ?? false,
            swapped: previous?.swapped ?? false,
        };
        channels.set(channel, state);
        for (const variant of info.variants) channelByMediaUrl.set(variant.url, channel);
        log('stream registered:', channel, info.variants.length, 'variants');
        return state.useAvcMaster && state.avcMaster ? state.avcMaster : text;
    }

    async function processMediaPlaylist(url: string, state: ChannelState, text: string): Promise<string> {
        const { info } = state;
        if (!hasAds(text, config.adMarkers)) {
            if (info.inAd) {
                info.inAd = false;
                info.backupVariants.clear();
                notify({ __adswap: 'ad-end', channel: info.channel });
                // Going back from a backup (or H.264) stream to the original one can leave the player stuck
                // ("channel offline" with audio only): start it afresh.
                if (state.swapped || state.useAvcMaster) {
                    state.swapped = false;
                    state.useAvcMaster = false;
                    notify({ __adswap: 'reload-player', channel: info.channel });
                }
            }
            return text;
        }

        if (!info.inAd) {
            info.inAd = true;
            info.backupVariants.clear(); // fresh tokens for every ad break
            notify({ __adswap: 'ad-start', channel: info.channel });
        }

        const wanted = info.variants.find((v) => v.url === url);
        // Backups are H.264: an HEVC player cannot decode them, so reload it on the H.264 variants first.
        if (wanted && isHevc(wanted.codecs) && state.avcMaster) {
            if (!state.useAvcMaster) {
                state.useAvcMaster = true;
                notify({ __adswap: 'reload-player', channel: info.channel });
            }
            // Until the reload lands, splicing H.264 into the HEVC player would turn the video black: strip instead.
            notify({ __adswap: 'ad-stripped', channel: info.channel });
            return stripAds(text);
        }

        const clean = await findCleanPlaylist(info, wanted);
        if (clean) {
            state.swapped = true;
            notify({ __adswap: 'ad-swapped', channel: info.channel, playerType: clean.playerType });
            return clean.text;
        }
        notify({ __adswap: 'ad-stripped', channel: info.channel });
        return stripAds(text);
    }

    scope.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        // The H.264 master pads URLs with spaces to keep them unique; fetch drops them, the lookup must too.
        const url = requestUrl(input).trim();

        // Master playlist of a live channel: remember its variants.
        const master = MASTER_PLAYLIST_RE.exec(url);
        if (master) {
            const res = await realFetch(input, init);
            if (!res.ok) return res;
            return textResponse(res, registerMaster(url, master[1]!.toLowerCase(), await res.text()));
        }

        // Media playlist of a known stream (refreshed every ~2 seconds).
        const channel = channelByMediaUrl.get(url);
        const state = channel === undefined ? undefined : channels.get(channel);
        if (state) {
            const res = await realFetch(input, init);
            if (!res.ok) return res;
            return textResponse(res, await processMediaPlaylist(url, state, await res.text()));
        }

        return realFetch(input, init);
    };
}
