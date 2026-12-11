// Replaces fetch inside the player worker to rewrite playlists that contain ads.

import type { Config } from '../config.ts';
import { createLogger } from '../log.ts';
import { isAdSwapMessage, type GqlHeaders, type HeadersMessage, type WorkerEvent } from '../messages.ts';
import { createBackupFinder, type StreamInfo } from './backup.ts';
import {
    buildAvcMaster,
    hasAds,
    hasSegments,
    isHevc,
    lastLiveSegment,
    parseMasterPlaylist,
    stripAds,
} from './playlist.ts';

/** The parts of the worker global scope the hook uses. */
export interface WorkerScope {
    fetch: typeof fetch;
    postMessage(message: unknown): void;
    addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
    setTimeout(handler: () => void, timeout: number): unknown;
    clearTimeout(id: unknown): void;
}

// Twitch uses both /api/channel/hls/ and /api/v2/channel/hls/.
const MASTER_PLAYLIST_RE = /usher\.ttvnw\.net\/api\/(?:v2\/)?channel\/hls\/([^/.?]+)\.m3u8/;

/** During an ad break, a player that fetches no media playlist for this long is stuck (it refreshes every ~2 s). */
export const STALL_TIMEOUT_MS = 8000;
/** Reloads attempted for one stall before giving up. */
export const MAX_STALL_RELOADS = 3;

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
    /** The player type of the backup spliced in during the current ad break, if any. */
    swappedPlayer: string | null;
    /** The last live segment served to the player, to never serve a playlist without segments. */
    lastLiveSegment: string | null;
    /** `Date.now()` of the last media playlist request. */
    lastFetch: number;
    /** Fires when the player stops fetching media playlists during an ad break. */
    watchdog: unknown;
    /** Reloads sent since the last media playlist request. */
    stallReloads: number;
}

export function installWorkerHook(scope: WorkerScope, config: Config): void {
    const realFetch = scope.fetch.bind(scope);
    const log = createLogger('[AdSwap/worker]', config.debug);
    const channels = new Map<string, ChannelState>();
    const channelByMediaUrl = new Map<string, string>();
    let gqlHeaders: GqlHeaders = {};

    const notify = (event: WorkerEvent) => scope.postMessage(event);
    const { findCleanPlaylist, fetchBackupPlaylist } = createBackupFinder({
        config,
        fetch: realFetch,
        getHeaders: () => gqlHeaders,
        log,
    });

    // Registered before Twitch's own listener, so our messages never reach it.
    scope.addEventListener('message', (event) => {
        if (!isAdSwapMessage(event.data)) return;
        event.stopImmediatePropagation();
        if (event.data.__adswap === 'headers') gqlHeaders = (event.data as HeadersMessage).headers;
    });

    function stopWatchdog(state: ChannelState): void {
        if (state.watchdog !== null) scope.clearTimeout(state.watchdog);
        state.watchdog = null;
    }

    function armWatchdog(state: ChannelState): void {
        stopWatchdog(state);
        state.watchdog = scope.setTimeout(() => {
            state.watchdog = null;
            if (!state.info.inAd || state.stallReloads >= MAX_STALL_RELOADS) return;
            // A player stuck on "channel offline" stops fetching playlists, so it would never see the end of the
            // break (and the reload that comes with it): reload it now, and again if it stays silent.
            state.stallReloads++;
            log('player stalled during an ad break, reloading it');
            notify({ __adswap: 'reload-player', channel: state.info.channel, stalledSince: state.lastFetch });
            armWatchdog(state);
        }, STALL_TIMEOUT_MS);
    }

    function registerMaster(url: string, channel: string, text: string): string {
        // The player moved to this channel: the others are no longer played, so their ad breaks would never see
        // an ad-free playlist again. End them now (no reload: the player is busy with the new channel).
        for (const other of channels.values()) {
            if (other.info.channel === channel) continue;
            stopWatchdog(other);
            if (!other.info.inAd) continue;
            other.info.inAd = false;
            other.info.backupVariants.clear();
            other.swappedPlayer = null;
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
        const state: ChannelState = previous ?? {
            info,
            avcMaster: null,
            useAvcMaster: false,
            swappedPlayer: null,
            lastLiveSegment: null,
            lastFetch: 0,
            watchdog: null,
            stallReloads: 0,
        };
        state.info = info;
        state.avcMaster = buildAvcMaster(text);
        channels.set(channel, state);
        for (const variant of info.variants) channelByMediaUrl.set(variant.url, channel);
        log('stream registered:', channel, info.variants.length, 'variants');
        return state.useAvcMaster && state.avcMaster ? state.avcMaster : text;
    }

    /**
     * `stripAds`, but a playlist left without segments keeps the last live one, so the player does not give up. With
     * no live segment to keep (a fresh player whose playlist is all ads, as on a pre-roll), the playlist is served
     * as is: an empty one shows "channel offline" until the break ends, the ad at least plays.
     */
    function strip(state: ChannelState, text: string): string {
        const out = stripAds(text);
        if (hasSegments(out)) {
            notify({ __adswap: 'ad-stripped', channel: state.info.channel });
            return out;
        }
        if (!state.lastLiveSegment) {
            log('only ads and no live segment to keep: ad left in');
            return text;
        }
        notify({ __adswap: 'ad-stripped', channel: state.info.channel });
        return `${out.trimEnd()}\n${state.lastLiveSegment}`;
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
                if (state.swappedPlayer || state.useAvcMaster) {
                    state.swappedPlayer = null;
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
            return strip(state, text);
        }

        // Once a backup is spliced in, stay on it until the break ends: going back to the original stream in the
        // middle of a break leaves the player stuck on "channel offline". When the backup gets ads too, strip them.
        if (state.swappedPlayer) {
            const backup = await fetchBackupPlaylist(info, state.swappedPlayer, wanted);
            if (backup !== null) {
                if (hasAds(backup, config.adMarkers)) return strip(state, backup);
                notify({ __adswap: 'ad-swapped', channel: info.channel, playerType: state.swappedPlayer });
                return backup;
            }
            // The backup is gone: the player must start afresh on the original stream.
            log('backup lost:', state.swappedPlayer);
            state.swappedPlayer = null;
            notify({ __adswap: 'reload-player', channel: info.channel });
            return strip(state, text);
        }

        const clean = await findCleanPlaylist(info, wanted);
        if (clean) {
            state.swappedPlayer = clean.playerType;
            notify({ __adswap: 'ad-swapped', channel: info.channel, playerType: clean.playerType });
            return clean.text;
        }
        return strip(state, text);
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
            state.lastFetch = Date.now();
            state.stallReloads = 0;
            const out = await processMediaPlaylist(url, state, await res.text());
            state.lastLiveSegment = lastLiveSegment(out) ?? state.lastLiveSegment;
            if (state.info.inAd) armWatchdog(state);
            else stopWatchdog(state);
            return textResponse(res, out);
        }

        return realFetch(input, init);
    };
}
