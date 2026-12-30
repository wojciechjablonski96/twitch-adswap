// Reloads Twitch's video player through its React internals (same approach as vaft).

import { reportError, type Logger } from '../log.ts';
import type { WorkerEvent } from '../messages.ts';
import { MAIN_VIDEO_SELECTOR } from './pbyp-mirror.ts';

/** Twitch's React internals have no types. */
type Node = Record<string, any>;

interface Fiber {
    stateNode?: unknown;
    child?: Fiber | null;
    sibling?: Fiber | null;
}

/** The root fiber of the React tree mounted on `#root`, for both legacy and concurrent roots. */
function findReactRoot(doc: Document): Fiber | null {
    const el = doc.querySelector('#root') as (Element & Node) | null;
    if (!el) return null;
    const legacy = el._reactRootContainer?._internalRoot?.current;
    if (legacy) return legacy as Fiber;
    const key = Object.keys(el).find((k) => k.startsWith('__reactContainer'));
    return key ? (el[key] as Fiber) : null;
}

/** Depth-first search (children before siblings) for a component instance that `match` accepts. */
export function findStateNode(root: Fiber, match: (node: Node) => boolean): Node | null {
    const stack: Fiber[] = [root];
    while (stack.length > 0) {
        const fiber = stack.pop()!;
        const node = fiber.stateNode;
        if (node && typeof node === 'object' && match(node as Node)) return node as Node;
        if (fiber.sibling) stack.push(fiber.sibling);
        if (fiber.child) stack.push(fiber.child);
    }
    return null;
}

/**
 * Asks Twitch's player to load the stream again with a fresh access token, as after a quality change. Does nothing
 * when the player cannot be found, or when it is paused unless `force` is set (a player stuck on "channel offline"
 * reports itself paused). Returns true if a reload was started.
 */
export function reloadPlayer(doc: Document, log: Logger, { force = false } = {}): boolean {
    try {
        const root = findReactRoot(doc);
        if (!root) {
            log('reload: React root not found');
            return false;
        }
        let player = findStateNode(root, (n) => n.setPlayerActive && n.props?.mediaPlayerInstance)?.props
            .mediaPlayerInstance as Node | undefined;
        if (player?.playerInstance) player = player.playerInstance as Node;
        const state = findStateNode(root, (n) => n.setSrc && n.setInitialPlaybackSettings);
        if (!player || !state) {
            log('reload: player not found');
            return false;
        }
        if (!force && (player.isPaused?.() || player.core?.paused)) {
            log('reload skipped: player paused');
            return false;
        }
        log('reloading the player');
        state.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
        player.play?.();
        return true;
    } catch (error) {
        reportError(log, 'reload failed:', error);
        return false;
    }
}

/** After an ad cut short, how long the page waits for Twitch's ad UI to close by itself before reloading the player. */
export const AD_UI_CHECK_MS = 5000;

/**
 * Reloads the player if Twitch's ad notice (`video-ad-label`) is still in the page, `AD_UI_CHECK_MS` after a break
 * whose ad was cut short: a reload often brings a pre-roll, so it is only worth it while that UI is stuck. Returns
 * true if a reload was started.
 */
export function reloadIfAdUiUp(doc: Document, log: Logger): boolean {
    if (!doc.querySelector('[data-a-target="video-ad-label"]')) {
        log("Twitch's ad UI closed by itself: no reload");
        return false;
    }
    log("Twitch's ad UI still up after the break: reloading the player");
    return reloadPlayer(doc, log);
}

/** First path segments of Twitch pages that are not a channel, where the mini-player can keep playing one. */
const NOT_CHANNEL_PATHS = new Set([
    'directory',
    'following',
    'search',
    'settings',
    'subscriptions',
    'inventory',
    'drops',
    'wallet',
    'friends',
    'messages',
    'videos',
    'downloads',
    'turbo',
    'prime',
    'store',
    'jobs',
    'team',
    'p',
]);

/** Path segments that come before the channel: `/popout/`, moderator, embed, and the dashboard's `/u/`. */
const CHANNEL_PREFIXES = new Set(['popout', 'moderator', 'embed', 'u']);

/** The channel the path of `url` names, in lower case, or undefined when it names none. */
function pathChannel(url: URL): string | undefined {
    const segments = url.pathname.toLowerCase().split('/').filter(Boolean);
    // More than one can come first: `/popout/u/<login>`.
    const named = segments.find((segment) => !CHANNEL_PREFIXES.has(segment));
    return named === undefined || NOT_CHANNEL_PATHS.has(named) ? undefined : named;
}

/** Whether the page at `href` shows `channel`: a `channel` query parameter, or a path that names it. */
export function playsChannel(channel: string, href: string): boolean {
    const url = new URL(href);
    const ch = channel.toLowerCase();
    return url.searchParams.get('channel')?.toLowerCase() === ch || pathChannel(url) === ch;
}

/**
 * Whether the address `href` names a channel other than `channel`: a `channel` query parameter, a popout, moderator,
 * embed or dashboard path, or a channel page (a first path segment that is not one of `NOT_CHANNEL_PATHS`). The front
 * page and the other pages name none: their player can show any channel.
 */
export function namesOtherChannel(channel: string, href: string): boolean {
    const url = new URL(href);
    const ch = channel.toLowerCase();
    const param = url.searchParams.get('channel');
    if (param) return param.toLowerCase() !== ch;
    const named = pathChannel(url);
    return named !== undefined && named !== ch;
}

/** How long `createInputLog` keeps an input: longer than all the reloads the worker asks for one stall. */
export const USER_INPUT_KEPT_MS = 60_000;

/** The inputs that paused the player, or may have. */
export interface InputLog {
    record: (event: Event) => void;
    /** `Date.now()` times of the last inputs, oldest first. */
    times: () => readonly number[];
}

/** `<input>` types that take no text: their keys can be the player's (its volume slider). */
const NOT_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'button']);

function isTextField(target: EventTarget | null): boolean {
    const el = target as Partial<HTMLInputElement> | null;
    if (el?.isContentEditable || el?.tagName === 'TEXTAREA') return true;
    return el?.tagName === 'INPUT' && !NOT_TEXT_INPUTS.has(el.type ?? '');
}

/** `HTMLMediaElement.HAVE_FUTURE_DATA`: the video has data to go on playing. */
const HAVE_FUTURE_DATA = 3;

/**
 * Whether a `pause` event is the main video stopping while it could go on: someone paused it, maybe with no input on
 * the page (a media key, a headset, the picture-in-picture window). A stuck player reports itself paused too, but it
 * has run out of data or ended.
 */
function pausedWhilePlayable(target: EventTarget | null): boolean {
    const video = target as Partial<HTMLVideoElement> | null;
    if (!video?.matches?.(MAIN_VIDEO_SELECTOR)) return false;
    return video.ended === false && (video.readyState ?? 0) >= HAVE_FUTURE_DATA;
}

/**
 * Keeps the user's inputs of the last `USER_INPUT_KEPT_MS`: the one that paused the player may be followed by others
 * before the worker finds the player silent. Keys typed in a text field (the chat) are left out: they pause nothing.
 * So are the pauses that `pausedWhilePlayable` does not put down to someone.
 */
export function createInputLog(now: () => number = Date.now): InputLog {
    const times: number[] = [];
    return {
        record(event) {
            if (event.type === 'keydown' && isTextField(event.target)) return;
            if (event.type === 'pause' && !pausedWhilePlayable(event.target)) return;
            const at = now();
            times.push(at);
            while (at - times[0]! > USER_INPUT_KEPT_MS) times.shift();
        },
        times: () => times,
    };
}

/** Feeds `inputs` with what can pause the player. Media events do not bubble: they are caught on their way down. */
export function listenForInputs(doc: Document, inputs: InputLog): void {
    for (const type of ['pointerdown', 'keydown', 'pause']) {
        doc.addEventListener(type, inputs.record, { capture: true, passive: true });
    }
}

/** A user input this close to the player's last playlist fetch means the user paused it: no recovery reload. */
const USER_PAUSE_WINDOW = { before: 1000, after: 3000 };

/**
 * Whether a player that stopped fetching playlists at `stalledSince` should be reloaded: only if the page still
 * plays `channel`, is not hidden (`pageHidden`: in a background tab the player stops by itself, and a fresh one
 * stops again after one playlist), and if the user did not act (`userInputs`, `Date.now()` times) just when it
 * stopped, whatever they did later.
 */
export function shouldRecoverStall(
    channel: string,
    stalledSince: number,
    href: string,
    userInputs: readonly number[],
    pageHidden: boolean,
): boolean {
    if (pageHidden || !playsChannel(channel, href)) return false;
    return !userInputs.some(
        (at) => at >= stalledSince - USER_PAUSE_WINDOW.before && at <= stalledSince + USER_PAUSE_WINDOW.after,
    );
}

/** What `handleReloadRequest` needs from the page, read at the time it is used. */
export interface ReloadPage {
    doc: Document;
    log: Logger;
    href: () => string;
    hidden: () => boolean;
    /** `Date.now()` times of the last pointer and key inputs, and pauses (`createInputLog`). */
    userInputs: () => readonly number[];
    /** Number of ad breaks seen so far. */
    adBreaks: () => number;
    later: (run: () => void, ms: number) => void;
}

/** Carries out a worker's `reload-player` request on the page's player. */
export function handleReloadRequest(
    event: Extract<WorkerEvent, { __adswap: 'reload-player' }>,
    page: ReloadPage,
): void {
    const { doc, log } = page;
    // The page reloads its main player: a request from the worker of a channel other than the one the page shows (a
    // preview, a player left from the last channel) is not about it.
    const shown = () => !namesOtherChannel(event.channel, page.href());
    if (event.ifAdUi) {
        const breakAtRequest = page.adBreaks();
        page.later(() => {
            if (page.adBreaks() === breakAtRequest && shown()) reloadIfAdUiUp(doc, log);
        }, AD_UI_CHECK_MS);
    } else if (event.stalledSince === undefined) {
        if (shown()) reloadPlayer(doc, log);
        else log('reload for another channel left alone:', event.channel);
    } else if (shouldRecoverStall(event.channel, event.stalledSince, page.href(), page.userInputs(), page.hidden())) {
        reloadPlayer(doc, log, { force: true });
    } else log('stalled player left alone (paused by the user, background tab, or another channel)');
}
