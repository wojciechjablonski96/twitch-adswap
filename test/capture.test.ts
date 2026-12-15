import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import type { CapturedPlaylist } from '../src/messages.ts';
import { isCapturedPlaylist, MAX_KEPT_CAPTURES, recordCapture } from '../src/page/capture.ts';
import { CAPTURE_AFTER, CAPTURE_BEFORE, createPlaylistCapture, MAX_CAPTURED } from '../src/worker/capture.ts';

let at = 0;
const playlist = (ads: boolean, player = 1): CapturedPlaylist => ({
    player,
    channel: 'c',
    url: 'https://main.m3u8',
    at: at++,
    ads,
    text: ads ? 'ad' : 'live',
});

function capture() {
    const sent: CapturedPlaylist[] = [];
    return { record: createPlaylistCapture((p) => sent.push(p)), sent };
}

describe('createPlaylistCapture', () => {
    test('sends nothing while no playlist has ads', () => {
        const { record, sent } = capture();
        for (let i = 0; i < 20; i++) record(playlist(false));
        assert.deepEqual(sent, []);
    });

    test('sends the last ad-free playlists before a break, the break, and the first ones after it', () => {
        const { record, sent } = capture();
        const before = Array.from({ length: CAPTURE_BEFORE + 2 }, () => playlist(false));
        const ads = [playlist(true), playlist(true)];
        const after = Array.from({ length: CAPTURE_AFTER + 2 }, () => playlist(false));
        for (const p of [...before, ...ads, ...after]) record(p);
        assert.deepEqual(sent, [...before.slice(-CAPTURE_BEFORE), ...ads, ...after.slice(0, CAPTURE_AFTER)]);
    });

    test('keeps the players apart', () => {
        const { record, sent } = capture();
        const other = playlist(false, 2);
        record(other);
        record(playlist(false, 1));
        const ad = playlist(true, 1);
        record(ad);
        record(playlist(false, 2));
        assert.deepEqual(
            sent.map((p) => p.player),
            [1, 1],
        );
        assert.equal(sent.at(-1), ad);
    });

    test('stops after MAX_CAPTURED playlists', () => {
        const { record, sent } = capture();
        for (let i = 0; i < MAX_CAPTURED + 10; i++) record(playlist(true));
        assert.equal(sent.length, MAX_CAPTURED);
    });
});

describe('recordCapture', () => {
    const g = globalThis as { __adswapCapture?: CapturedPlaylist[] };
    afterEach(() => delete g.__adswapCapture);

    test('keeps the playlists in __adswapCapture, the newest MAX_KEPT_CAPTURES', () => {
        const all = Array.from({ length: MAX_KEPT_CAPTURES + 5 }, () => playlist(true));
        for (const p of all) recordCapture(p);
        assert.deepEqual(g.__adswapCapture, all.slice(5));
    });

    test('isCapturedPlaylist checks the shape', () => {
        assert.equal(isCapturedPlaylist(playlist(true)), true);
        assert.equal(isCapturedPlaylist({ ...playlist(true), text: 1 }), false);
        assert.equal(isCapturedPlaylist(null), false);
    });
});
