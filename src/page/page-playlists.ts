// Twitch has a second player, based on hls.js (its flag `hlsjs_playback_adapter`), that loads its playlists with the
// page's `fetch` instead of in a worker. The worker's fetch hook runs on the page for it.

import type { Config } from '../config.ts';
import { reportError, type Logger } from '../log.ts';
import type { GqlHeaders, HeadersMessage, WorkerEvent } from '../messages.ts';
import { GONE_MS, type WorkerScope } from '../worker/hook.ts';
import { takeWorkerMessage } from './worker-hook.ts';

export interface PagePlaylistsOptions {
    config: Config;
    /** `installWorkerHook` of src/worker/hook.ts. */
    install: (scope: WorkerScope, config: Config, takesOver: (channel: string) => boolean) => void;
    /**
     * The page's `fetch` before AdSwap wrapped it: the hook's own requests must not go through `captureGqlHeaders`,
     * which would take the headers of a backup token for the viewer's.
     */
    twitchFetch: typeof fetch;
    getHeaders: () => GqlHeaders;
    onEvent: (event: WorkerEvent) => void;
    /** Whether the page can be showing this channel: a preview of another one must not end its ad break. */
    showsChannel: (channel: string) => boolean;
    log: Logger;
    /** Defaults to the page's; tests pass fakes. */
    timers?: Pick<WorkerScope, 'setTimeout' | 'clearTimeout'>;
    now?: () => number;
}

export interface PagePlaylists {
    /** Gives the hook the page's GQL headers, once it is installed. */
    sendHeaders(headers: GqlHeaders): void;
    /**
     * `onEvent` for the events of the workers. They are left out while the main player loads its media playlists on the
     * page: the workers then only have the small picture-by-picture player, and the page would take its stall for the
     * main player's and reload that one. The end of a break whose start was passed on is never left out.
     */
    workerEvents(onEvent: (event: WorkerEvent) => void): (event: WorkerEvent) => void;
}

/** The main player is the page's as long as the page loaded a live's media playlist this recently: every 2 s or so. */
export const PAGE_PLAYER_MS = 30_000;

const PLAYLIST_RE = /\.m3u8(?:[?#]|\s*$)/;
const LIVE_MASTER_RE = /^https:\/\/usher\.ttvnw\.net\/api\/(?:v2\/)?channel\/hls\//;

function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

/** `res` with the URL it was asked for: a `Response` made by the hook has none, and hls.js reads it. */
function withUrl(res: Response, url: string): Response {
    if (!res.url) Object.defineProperty(res, 'url', { value: url, configurable: true });
    return res;
}

/**
 * Wraps the page's `fetch`: from the first live master playlist the page asks for itself, playlists go through the
 * worker's hook. Until then, and for every other request, nothing changes: with Twitch's usual player, which loads its
 * playlists in a worker, the hook is never installed.
 */
export function hookPagePlaylists(win: Pick<typeof globalThis, 'fetch'>, options: PagePlaylistsOptions): PagePlaylists {
    const { config, install, twitchFetch, getHeaders, onEvent, showsChannel, log } = options;
    const timers = options.timers ?? {
        setTimeout: (handler: () => void, timeout: number) => setTimeout(handler, timeout),
        clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
    };
    const pageFetch = win.fetch;
    const listeners: ((event: MessageEvent) => void)[] = [];
    let tried = false;
    let scope: WorkerScope | null = null;
    const now = options.now ?? Date.now;
    /**
     * The media playlists of the lives whose master the page loaded. All those of one master share its entry: a change
     * of quality asks for one not asked for yet. `seenAt`: when the master was loaded or one of them last asked for.
     */
    const liveMedia = new Map<string, { seenAt: number }>();
    let lastLiveMedia = -Infinity;

    function sendHeaders(headers: GqlHeaders): void {
        const data: HeadersMessage = { __adswap: 'headers', headers };
        for (const listener of listeners) listener({ data, stopImmediatePropagation: () => {} } as MessageEvent);
    }

    async function rememberLive(master: Response): Promise<void> {
        try {
            const lines = (await master.text()).split('\n');
            const entry = { seenAt: now() };
            // Those of the lives gone for `GONE_MS` are forgotten, as the hook forgets their players.
            for (const [url, { seenAt }] of liveMedia) if (entry.seenAt - seenAt >= GONE_MS) liveMedia.delete(url);
            for (const line of lines) {
                if (line.trim() && !line.startsWith('#')) liveMedia.set(line.trim(), entry);
            }
        } catch {
            // The player reads the same answer, and reports it.
        }
    }

    function start(): void {
        tried = true;
        try {
            const created: WorkerScope = {
                fetch: twitchFetch,
                postMessage(message) {
                    const event = takeWorkerMessage(message);
                    try {
                        if (event) onEvent(event);
                    } catch (err) {
                        reportError(log, 'could not handle an event of the page playlists:', err);
                    }
                },
                addEventListener: (_type, listener) => listeners.push(listener),
                ...timers,
            };
            install(created, config, showsChannel);
            sendHeaders(getHeaders());
            scope = created;
            log('the page loads its playlists itself (hls.js player): hooked');
        } catch (err) {
            reportError(log, 'could not hook the playlists of the page:', err);
        }
    }

    win.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
        let url = '';
        try {
            url = requestUrl(input);
            if (!tried && LIVE_MASTER_RE.test(url)) start();
        } catch {
            // never break the site
        }
        if (!scope || !PLAYLIST_RE.test(url)) return pageFetch.call(this, input, init);
        // A master alone can be a prefetch for the player of a worker.
        const live = liveMedia.get(url.trim());
        if (live) lastLiveMedia = live.seenAt = now();
        const isMaster = LIVE_MASTER_RE.test(url);
        // hls.js gives its signal in a `Request`; one in `init` comes first, as for the browser's fetch.
        const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
        return scope.fetch(input, init).then(async (res) => {
            // The hook can answer long after hls.js gave up: reject then, as the browser's fetch does.
            signal?.throwIfAborted();
            if (isMaster && res.ok) await rememberLive(res.clone());
            return withUrl(res, url.trim());
        });
    } as typeof fetch;

    function workerEvents(pass: (event: WorkerEvent) => void): (event: WorkerEvent) => void {
        const breaks = new Set<string>();
        return (event) => {
            const { __adswap: type, channel } = event;
            const endsShownBreak = type === 'ad-end' && breaks.delete(channel);
            if (!endsShownBreak && now() - lastLiveMedia <= PAGE_PLAYER_MS) {
                log('event of the small player left out:', type);
                return;
            }
            if (type !== 'ad-end' && type !== 'reload-player' && type !== 'ad-free-player') breaks.add(channel);
            pass(event);
        };
    }

    return { sendHeaders, workerEvents };
}
