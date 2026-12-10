// Replaces fetch inside the player worker to rewrite playlists that contain ads.

import type { Config } from '../config.ts';
import { createLogger } from '../log.ts';
import { isAdSwapMessage, type GqlHeaders, type HeadersMessage, type WorkerEvent } from '../messages.ts';
import { createBackupFinder, type StreamInfo } from './backup.ts';
import { hasAds, parseMasterPlaylist, stripAds } from './playlist.ts';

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

export function installWorkerHook(scope: WorkerScope, config: Config): void {
    const realFetch = scope.fetch.bind(scope);
    const log = createLogger('[AdSwap/worker]', config.debug);
    const streamsByMediaUrl = new Map<string, StreamInfo>();
    let gqlHeaders: GqlHeaders = {};

    const notify = (event: WorkerEvent) => scope.postMessage(event);
    const findCleanPlaylist = createBackupFinder({ config, fetch: realFetch, getHeaders: () => gqlHeaders, log });

    // Registered before Twitch's own listener, so our messages never reach it.
    scope.addEventListener('message', (event) => {
        if (!isAdSwapMessage(event.data)) return;
        event.stopImmediatePropagation();
        if (event.data.__adswap === 'headers') gqlHeaders = (event.data as HeadersMessage).headers;
    });

    async function processMediaPlaylist(url: string, info: StreamInfo, text: string): Promise<string> {
        if (!hasAds(text, config.adMarkers)) {
            if (info.inAd) {
                info.inAd = false;
                info.backupVariants.clear();
                notify({ __adswap: 'ad-end', channel: info.channel });
            }
            return text;
        }

        if (!info.inAd) {
            info.inAd = true;
            info.backupVariants.clear(); // fresh tokens for every ad break
            notify({ __adswap: 'ad-start', channel: info.channel });
        }

        const wanted = info.variants.find((v) => v.url === url);
        const clean = await findCleanPlaylist(info, wanted);
        if (clean) {
            notify({ __adswap: 'ad-swapped', channel: info.channel, playerType: clean.playerType });
            return clean.text;
        }
        notify({ __adswap: 'ad-stripped', channel: info.channel });
        return stripAds(text);
    }

    scope.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = requestUrl(input);

        // Master playlist of a live channel: remember its variants.
        const master = MASTER_PLAYLIST_RE.exec(url);
        if (master) {
            const res = await realFetch(input, init);
            if (!res.ok) return res;
            const text = await res.text();
            const info: StreamInfo = {
                channel: master[1]!.toLowerCase(),
                masterUrl: url,
                variants: parseMasterPlaylist(text),
                backupVariants: new Map(),
                lastGoodPlayer: null,
                inAd: false,
            };
            for (const variant of info.variants) streamsByMediaUrl.set(variant.url, info);
            log('stream registered:', info.channel, info.variants.length, 'variants');
            return textResponse(res, text);
        }

        // Media playlist of a known stream (refreshed every ~2 seconds).
        const info = streamsByMediaUrl.get(url);
        if (info) {
            const res = await realFetch(input, init);
            if (!res.ok) return res;
            return textResponse(res, await processMediaPlaylist(url, info, await res.text()));
        }

        return realFetch(input, init);
    };
}
