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
 * when the player is paused or cannot be found. Returns true if a reload was started.
 */
export function reloadPlayer(doc: Document, log: Logger): boolean {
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
        if (player.isPaused?.() || player.core?.paused) return false;
        log('reloading the player');
        state.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
        player.play?.();
        return true;
    } catch (error) {
        log('reload failed:', error);
        return false;
    }
}
