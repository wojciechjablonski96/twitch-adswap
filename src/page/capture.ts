// Keeps the playlists the worker captures (`config.capture`) on the page, to be copied from the console.

import type { CapturedPlaylist } from '../messages.ts';

/** Playlists kept on the page, from every worker: the oldest go first. */
export const MAX_KEPT_CAPTURES = 240;

/** Adds `playlist` to `globalThis.__adswapCapture`. */
export function recordCapture(playlist: CapturedPlaylist): void {
    const g = globalThis as { __adswapCapture?: CapturedPlaylist[] };
    const kept = (g.__adswapCapture ??= []);
    kept.push(playlist);
    if (kept.length > MAX_KEPT_CAPTURES) kept.splice(0, kept.length - MAX_KEPT_CAPTURES);
}

/** True for a playlist sent by the worker: the page does not trust its shape blindly. */
export function isCapturedPlaylist(data: unknown): data is CapturedPlaylist {
    const p = data as Partial<CapturedPlaylist> | null;
    return (
        typeof p === 'object' &&
        p !== null &&
        typeof p.player === 'number' &&
        typeof p.channel === 'string' &&
        typeof p.url === 'string' &&
        typeof p.at === 'number' &&
        typeof p.ads === 'boolean' &&
        typeof p.text === 'string'
    );
}
