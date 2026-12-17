// Reloads Twitch's video player through its React internals (same approach as vaft).

import type { Logger } from '../log.ts';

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
        log('reload failed:', error);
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

/** A user input this close to the player's last playlist fetch means the user paused it: no recovery reload. */
const USER_PAUSE_WINDOW = { before: 1000, after: 3000 };

/**
 * Whether a player that stopped fetching playlists at `stalledSince` should be reloaded: only if the page still
 * plays `channel`, is not hidden (`pageHidden`: in a background tab the player stops by itself, and a fresh one
 * stops again after one playlist), and if the user did not act (`lastUserInput`, a `Date.now()` time) just when it
 * stopped.
 */
export function shouldRecoverStall(
    channel: string,
    stalledSince: number,
    href: string,
    lastUserInput: number,
    pageHidden: boolean,
): boolean {
    if (pageHidden) return false;
    const url = new URL(href);
    const ch = channel.toLowerCase();
    const plays =
        url.searchParams.get('channel')?.toLowerCase() === ch || url.pathname.toLowerCase().split('/').includes(ch);
    if (!plays) return false;
    const delta = lastUserInput - stalledSince;
    return delta < -USER_PAUSE_WINDOW.before || delta > USER_PAUSE_WINDOW.after;
}
