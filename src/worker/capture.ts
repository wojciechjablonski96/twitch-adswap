// Copies of a player's media playlists around each ad break (`config.capture`), for test fixtures.

import type { CapturedPlaylist } from '../messages.ts';

/** Ad-free playlists kept from just before a break. */
export const CAPTURE_BEFORE = 3;
/** Ad-free playlists kept after a break. */
export const CAPTURE_AFTER = 5;
/** Playlists a worker sends at most (a playlist is about 20–45 KB). */
export const MAX_CAPTURED = 120;

export type CaptureRecorder = (playlist: CapturedPlaylist) => void;

/**
 * Returns a recorder for every media playlist a player fetches. It sends on: each playlist with ads, the last
 * `CAPTURE_BEFORE` ad-free ones before it and the first `CAPTURE_AFTER` ad-free ones after it, per player, up to
 * `MAX_CAPTURED` in all. Ad-free playlists far from a break are dropped.
 */
export function createPlaylistCapture(send: (playlist: CapturedPlaylist) => void): CaptureRecorder {
    const players = new Map<number, { recent: CapturedPlaylist[]; after: number }>();
    let sent = 0;
    const keep = (playlist: CapturedPlaylist) => {
        if (sent >= MAX_CAPTURED) return;
        sent++;
        send(playlist);
    };
    return (playlist) => {
        let player = players.get(playlist.player);
        if (!player) players.set(playlist.player, (player = { recent: [], after: 0 }));
        if (playlist.ads) {
            for (const before of player.recent) keep(before);
            player.recent = [];
            player.after = CAPTURE_AFTER;
            keep(playlist);
        } else if (player.after > 0) {
            player.after--;
            keep(playlist);
        } else {
            player.recent.push(playlist);
            if (player.recent.length > CAPTURE_BEFORE) player.recent.shift();
        }
    };
}
