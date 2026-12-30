// Messages exchanged between the page and the hooked player worker.

/** Global the worker reads its configuration from. */
export const CONFIG_GLOBAL = '__ADSWAP_CONFIG__';

export const GQL_HEADER_NAMES = [
    'Client-Integrity',
    'X-Device-Id',
    'Client-Version',
    'Client-Session-Id',
    'Authorization',
] as const;

export type GqlHeaderName = (typeof GQL_HEADER_NAMES)[number];
export type GqlHeaders = Partial<Record<GqlHeaderName, string>>;

/** Page → worker */
export interface HeadersMessage {
    __adswap: 'headers';
    headers: GqlHeaders;
}

/**
 * The player a notice of a break is about. `small` is set for the small picture-by-picture player: the page's banner,
 * ad UI and mirror are those of the main player.
 */
interface NoticeAbout {
    channel: string;
    small?: true;
}

/** Worker → page */
export type WorkerEvent =
    | ({ __adswap: 'ad-start' } & NoticeAbout)
    | ({ __adswap: 'ad-swapped'; playerType: string; preroll?: true } & NoticeAbout)
    | ({ __adswap: 'ad-stripped' } & NoticeAbout)
    /** No ad-free source: the player is served the ad. */
    | ({ __adswap: 'ad-shown' } & NoticeAbout)
    | { __adswap: 'ad-end'; channel: string }
    /**
     * During a break, whether another player of the channel (the small picture-by-picture one) plays an ad-free
     * playlist: sent when that changes, so the page shows that player's live only while it has no ad of its own.
     */
    | { __adswap: 'ad-free-player'; channel: string; available: boolean }
    /**
     * Asks the page to reload Twitch's player: codec change (HEVC to H.264 and back), Twitch's ad UI left up after an ad
     * left in is cut, a stalled player, or leaving a lower-quality backup after the break. `stalledSince` is set when
     * the player stopped fetching playlists during an ad break: the time (`Date.now()`) of its last fetch. The page
     * then reloads it even if it reports itself paused, unless the user paused it. `ifAdUi` is set after an ad left in
     * is cut: the page waits a few seconds and reloads only if Twitch's ad UI is still up, since a reload often brings
     * a pre-roll of its own.
     */
    | { __adswap: 'reload-player'; channel: string; stalledSince?: number; ifAdUi?: true };

/** One media playlist of a player, as Twitch served it, kept with `config.capture` on. */
export interface CapturedPlaylist {
    /** Number of the player (its master playlist) in the worker. */
    player: number;
    channel: string;
    url: string;
    /** `Date.now()` when it was fetched. */
    at: number;
    /** Whether it has one of `config.adMarkers`. */
    ads: boolean;
    text: string;
}

/** Worker → page, with `config.capture` on. Not a `WorkerEvent`. */
export interface CaptureMessage {
    __adswap: 'capture';
    playlist: CapturedPlaylist;
}

const WORKER_EVENT_TYPES: ReadonlySet<string> = new Set<WorkerEvent['__adswap']>([
    'ad-start',
    'ad-swapped',
    'ad-stripped',
    'ad-shown',
    'ad-end',
    'ad-free-player',
    'reload-player',
]);

/** The worker events that change the notice and Twitch's ad UI (all but `ad-free-player`). */
export type NoticeEvent = Exclude<WorkerEvent, { __adswap: 'ad-free-player' }>;

/** True for the events the worker sends to the page. */
export function isWorkerEvent(data: unknown): data is WorkerEvent {
    return isAdSwapMessage(data) && WORKER_EVENT_TYPES.has(data.__adswap);
}

export function isAdSwapMessage(data: unknown): data is { __adswap: string } {
    return typeof data === 'object' && data !== null && typeof (data as { __adswap?: unknown }).__adswap === 'string';
}
