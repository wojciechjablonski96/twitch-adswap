// Fake Twitch playlists and a fake worker scope whose fetch simulates Twitch.

import type { CaptureMessage, CapturedPlaylist, WorkerEvent } from '../src/messages.ts';
import type { WorkerScope } from '../src/worker/hook.ts';

export const USHER_URL = 'https://usher.ttvnw.net/api/channel/hls/somechannel.m3u8?sig=orig&token=orig';
export const MAIN_MEDIA_URL = 'https://weaver/main1080.m3u8';

export const MASTER =
    '#EXTM3U\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080,FRAME-RATE=60.000,VIDEO="chunked"\n' +
    'https://weaver/main1080.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=852x480,FRAME-RATE=30.000,VIDEO="480p30"\n' +
    'https://weaver/main480.m3u8\n';

export const HEVC_MEDIA_URL = 'https://weaver/main1440hevc.m3u8';

/** A 1440p stream: HEVC source plus H.264 transcodes. */
export const HEVC_MASTER =
    '#EXTM3U\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=2560x1440,CODECS="hvc1.1.2.L150,mp4a.40.2",VIDEO="chunked"\n' +
    HEVC_MEDIA_URL +
    '\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="1080p60"\n' +
    MAIN_MEDIA_URL +
    '\n';

/**
 * The master playlist of a backup stream for the player type `playerType`: a first variant `height` high, then one
 * for each of `lowerHeights`.
 */
export function backupMaster(height: number, playerType: string, lowerHeights: readonly number[] = []): string {
    const variant = (h: number, suffix: string) =>
        `#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=${(h * 16) / 9}x${h},FRAME-RATE=30.000,VIDEO="${h}p30"\n` +
        `https://weaver/backup.m3u8?type=${playerType}${suffix}\n`;
    return '#EXTM3U\n' + variant(height, '') + lowerHeights.map((h) => variant(h, `&height=${h}`)).join('');
}

export const AD_PLAYLIST =
    '#EXTM3U\n' +
    '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n' +
    '#EXT-X-PROGRAM-DATE-TIME:a\n' +
    '#EXTINF:2.000,Amazon\n' +
    'https://ad.ts\n' +
    '#EXT-X-PROGRAM-DATE-TIME:b\n' +
    '#EXTINF:2.000,live\n' +
    'https://live.ts\n' +
    '#EXT-X-TWITCH-PREFETCH:https://ad2.ts';

/** A playlist whose ads are over: the live is back, but Twitch keeps the ad segments in it for a while. */
export const ADS_OVER_PLAYLIST =
    '#EXTM3U\n' +
    '#EXT-X-MEDIA-SEQUENCE:10\n' +
    '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-15T20:00:00.000Z",DURATION=30\n' +
    '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="2026-12-15T20:00:30.000Z",X-TV-TWITCH-STREAM-SOURCE="live"\n' +
    '#EXTINF:2.000,Amazon\n' +
    'https://ad.ts\n' +
    '#EXTINF:2.000,live\n' +
    'https://live.ts\n' +
    '#EXTINF:2.000,live\n' +
    'https://live2.ts';

export const CLEAN_PLAYLIST = '#EXTM3U\n#EXTINF:2.000,live\nhttps://clean.ts';

export interface FakeTwitch {
    /** Whether the main stream / the backup stream currently carry ads. */
    mainHasAds: boolean;
    backupHasAds: boolean;
    /** The main media playlist served instead, whatever `mainHasAds` says. */
    mainPlaylist: string | null;
    /** The media playlists served for some backup player types (`type-platform` if not web), whatever else is set. */
    backupPlaylists: Record<string, string>;
    /** Backup player types (`type-platform` if not web) whose stream carries ads, whatever `backupHasAds` says. */
    adPlayerTypes: string[];
    /** Whether GQL refuses to hand out backup tokens. */
    gqlFails: boolean;
    /** Whether GQL refuses backup tokens asked for without a `Client-Integrity` header. */
    gqlNeedsIntegrity: boolean;
    /** Whether GQL refuses backup tokens asked for without an `X-Device-Id` header. */
    gqlNeedsDevice: boolean;
    /** Whether the backup media playlist answers with an error. */
    backupFails: boolean;
    /** How many more backup media playlist requests answer with an error, before they answer again. */
    backupFailures: number;
    /** The height of the first variant of the backup streams. */
    backupHeight: number;
    /** The heights of the other variants of the backup streams. */
    backupLowerHeights: number[];
    requests: string[];
    gqlBodies: { variables: { playerType: string; platform: string } }[];
    gqlHeaders: Headers[];
}

export function fakeTwitchFetch(state: FakeTwitch): typeof fetch {
    return async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        state.requests.push(url);
        const host = new URL(url).hostname;
        if (host === 'gql.twitch.tv') {
            state.gqlBodies.push(JSON.parse(String(init?.body)));
            state.gqlHeaders.push(new Headers(init?.headers));
            if (state.gqlFails) return new Response('', { status: 500 });
            if (state.gqlNeedsIntegrity && !new Headers(init?.headers).has('Client-Integrity')) {
                return Response.json({ errors: [{ message: 'integrity check failed' }] });
            }
            if (state.gqlNeedsDevice && !new Headers(init?.headers).has('X-Device-Id')) {
                return Response.json({ data: { streamPlaybackAccessToken: null } });
            }
            // The token names the player type (and the platform, if not web), so each backup gets its own media
            // playlist URL.
            const { playerType, platform } = JSON.parse(String(init?.body)).variables;
            const value = `v-${playerType}${platform === 'web' ? '' : `-${platform}`}`;
            return Response.json({ data: { streamPlaybackAccessToken: { value, signature: 's' } } });
        }
        if (host === 'usher.ttvnw.net') {
            if (!url.includes('sig=s')) return new Response(MASTER);
            const playerType = new URL(url).searchParams.get('token')!.slice(2);
            return new Response(backupMaster(state.backupHeight, playerType, state.backupLowerHeights));
        }
        if (url.includes('main')) {
            return new Response(state.mainPlaylist ?? (state.mainHasAds ? AD_PLAYLIST : CLEAN_PLAYLIST));
        }
        if (url.includes('backup.m3u8')) {
            if (state.backupFails) return new Response('', { status: 404 });
            if (state.backupFailures > 0) {
                state.backupFailures--;
                return new Response('', { status: 404 });
            }
            const playerType = new URL(url).searchParams.get('type') ?? '';
            if (state.backupPlaylists[playerType] !== undefined) return new Response(state.backupPlaylists[playerType]);
            const ads = state.backupHasAds || state.adPlayerTypes.includes(playerType);
            return new Response(ads ? AD_PLAYLIST : CLEAN_PLAYLIST);
        }
        return new Response('', { status: 404 });
    };
}

export interface FakeScope extends WorkerScope {
    events: WorkerEvent['__adswap'][];
    lastEvent?: WorkerEvent;
    /** `available` of each `ad-free-player` event. */
    adFreeReports: boolean[];
    /** The worker's debug log lines (`log` messages, which are not in `events`). */
    logs: string[];
    /** The playlists the worker captured (`capture` messages, which are not in `events`). */
    captures: CapturedPlaylist[];
    twitch: FakeTwitch;
    /** Delivers a message to the listeners, as the page would. Returns true if it was swallowed. */
    receive(data: unknown): boolean;
    /** Moves the fake clock of `setTimeout` forward, running the timers that come due. */
    advance(ms: number): void;
}

export function fakeScope(overrides: Partial<FakeTwitch> = {}): FakeScope {
    const twitch: FakeTwitch = {
        mainHasAds: true,
        backupHasAds: false,
        mainPlaylist: null,
        adPlayerTypes: [],
        backupPlaylists: {},
        gqlFails: false,
        gqlNeedsIntegrity: false,
        gqlNeedsDevice: false,
        backupFails: false,
        backupFailures: 0,
        backupHeight: 720,
        backupLowerHeights: [],
        requests: [],
        gqlBodies: [],
        gqlHeaders: [],
        ...overrides,
    };
    const listeners: ((event: MessageEvent) => void)[] = [];
    const timers = new Map<number, { at: number; handler: () => void }>();
    let now = 0;
    let nextTimer = 1;
    const scope: FakeScope = {
        events: [],
        adFreeReports: [],
        logs: [],
        captures: [],
        twitch,
        fetch: fakeTwitchFetch(twitch),
        postMessage(message) {
            if ((message as { __adswap?: unknown }).__adswap === 'log') {
                scope.logs.push((message as { line: string }).line);
                return;
            }
            if ((message as { __adswap?: unknown }).__adswap === 'capture') {
                scope.captures.push((message as CaptureMessage).playlist);
                return;
            }
            scope.lastEvent = message as WorkerEvent;
            scope.events.push((message as WorkerEvent).__adswap);
            const event = message as WorkerEvent;
            if (event.__adswap === 'ad-free-player') scope.adFreeReports.push(event.available);
        },
        addEventListener(_type, listener) {
            listeners.push(listener);
        },
        receive(data) {
            let stopped = false;
            const event = { data, stopImmediatePropagation: () => (stopped = true) } as unknown as MessageEvent;
            for (const listener of listeners) {
                listener(event);
                if (stopped) break;
            }
            return stopped;
        },
        setTimeout(handler, timeout) {
            timers.set(nextTimer, { at: now + timeout, handler });
            return nextTimer++;
        },
        clearTimeout(id) {
            timers.delete(id as number);
        },
        advance(ms) {
            const end = now + ms;
            for (;;) {
                const due = [...timers].filter(([, t]) => t.at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
                if (!due) break;
                timers.delete(due[0]);
                now = due[1].at;
                due[1].handler();
            }
            now = end;
        },
    };
    return scope;
}

export async function text(scope: WorkerScope, url: string): Promise<string> {
    return (await scope.fetch(url)).text();
}

/** A player worker on the page: keeps what is posted to it, and `receive` sends the page a message from it. */
export class FakeWorker extends EventTarget {
    static readonly created: FakeWorker[] = [];
    readonly posted: unknown[] = [];
    terminated = false;
    failPost = false;

    readonly url: string | URL;

    constructor(url: string | URL) {
        super();
        this.url = url;
        FakeWorker.created.push(this);
    }

    postMessage(message: unknown): void {
        if (this.failPost) throw new Error('worker is gone');
        this.posted.push(message);
    }

    terminate(): void {
        this.terminated = true;
    }

    receive(data: unknown): boolean {
        const event = new MessageEvent('message', { data });
        let reachedTwitch = false;
        this.addEventListener('message', () => (reachedTwitch = true));
        this.dispatchEvent(event);
        return reachedTwitch;
    }
}

/** As much of a `<video>` as the mirror uses. */
export function fakeVideo() {
    const video = {
        paused: false,
        videoWidth: 640,
        readyState: 4,
        muted: false,
        volume: 1,
        style: { cssText: '' },
        isConnected: true,
        overlays: [] as { isConnected: boolean }[],
        addEventListener: () => {},
        removeEventListener: () => {},
        after(overlay: { isConnected: boolean }) {
            overlay.isConnected = true;
            video.overlays.push(overlay);
        },
        remove: () => void (video.isConnected = false),
        play: () => Promise.resolve(),
        captureStream: () => ({ getTracks: () => [] }),
    };
    return video;
}
