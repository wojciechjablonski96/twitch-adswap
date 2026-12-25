// Plays whole ad breaks through the worker's hook: a simulated player asks for its playlist every segment, and plays
// the segments numbered after the last one it has, as Twitch's player does.

import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import { DEFAULT_CONFIG, type Config } from '../src/config.ts';
import { installWorkerHook } from '../src/worker/hook.ts';
import { fakeScope, MAIN_MEDIA_URL, text, USHER_URL } from './fixtures.ts';

const START = Date.parse('2026-12-25T10:00:00.000Z');
const SEGMENT_MS = 2000;
/** Segments in a playlist: about 30 s, as Twitch serves. */
const WINDOW = 15;
/** The first segment of the ads of the stream. */
const AD_FROM = 20;
const LAST = 65;

/** Ads in place of segments `from` to `from + length - 1` of a stream. */
interface Ads {
    from: number;
    length: number;
}

const BACKUPS = ['embed', 'popout'] as const;
type Backups = Record<(typeof BACKUPS)[number], Ads>;

const config: Config = {
    ...DEFAULT_CONFIG,
    backupPlayers: BACKUPS.map((playerType) => ({ playerType, platform: 'web' })),
};

const dateOf = (segment: number) => new Date(START + segment * SEGMENT_MS).toISOString();

/** The playlist of a stream when `end` is its newest segment. Its segments are `L<n>` (live) and `ad<n>`. */
function streamPlaylist(name: string, sequence: number, end: number, { from, length }: Ads): string {
    const first = Math.max(0, end - WINDOW + 1);
    const lines = ['#EXTM3U', `#EXT-X-MEDIA-SEQUENCE:${sequence + first}`];
    if (length > 0 && end >= from && first < from + length) {
        lines.push(`#EXT-X-DATERANGE:ID="ad",CLASS="twitch-stitched-ad",START-DATE="${dateOf(from)}"`);
        if (end >= from + length) {
            lines.push(
                `#EXT-X-DATERANGE:ID="live",CLASS="twitch-stream-source",START-DATE="${dateOf(from + length)}",` +
                    'X-TV-TWITCH-STREAM-SOURCE="live"',
            );
        }
    }
    for (let n = first; n <= end; n++) {
        const ad = n >= from && n < from + length;
        lines.push(`#EXT-X-PROGRAM-DATE-TIME:${dateOf(n)}`, `#EXTINF:2.000,${ad ? 'Amazon' : 'live'}`);
        lines.push(`https://${name}.test/${ad ? 'ad' : 'L'}${n}.ts`);
    }
    return lines.join('\n');
}

interface Played {
    /** The segments played, in order. */
    segments: string[];
    /** The ad segments played after the end of the break was reported. */
    adsAfterEnd: string[];
}

/** Plays the stream to segment `LAST`. `every` tells, for a segment, whether the player asks for its playlist then. */
async function play(
    t: TestContext,
    length: number,
    backups: Backups | null,
    every: (end: number) => boolean = () => true,
): Promise<Played> {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ['Date'], now: START });
    const scope = fakeScope({ gqlFails: backups === null });
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    const played: Played = { segments: [], adsAfterEnd: [] };
    let last: number | null = null;
    for (let end = AD_FROM - 5; end <= LAST; end++) {
        t.mock.timers.tick(SEGMENT_MS);
        if (!every(end)) continue;
        scope.twitch.mainPlaylist = streamPlaylist('main', 1000, end, { from: AD_FROM, length });
        for (const [i, type] of BACKUPS.entries()) {
            if (backups) scope.twitch.backupPlaylists[type] = streamPlaylist(type, 5000 * i + 7, end, backups[type]);
        }
        const served = await text(scope, MAIN_MEDIA_URL);
        const first = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(served)![1]);
        const segments = served.split('\n').filter((line) => line.startsWith('https://'));
        last ??= first + segments.length - 2;
        for (const [i, url] of segments.entries()) {
            if (first + i <= last) continue;
            last = first + i;
            const name = /(\w+)\.ts$/.exec(url)![1]!;
            played.segments.push(name);
            if (name.startsWith('ad') && scope.events.includes('ad-end')) played.adsAfterEnd.push(name);
        }
    }
    return played;
}

const liveNumbers = (played: Played) =>
    played.segments.filter((name) => name.startsWith('L')).map((name) => Number(name.slice(1)));

/** Fails if a live segment is played twice or after a later one, or an ad once the break is over. */
function assertInOrder(played: Played, what: string): void {
    const live = liveNumbers(played);
    const back = live.findIndex((n, i) => i > 0 && n <= live[i - 1]!);
    assert.equal(back, -1, `${what}: went back in ${played.segments.join(' ')}`);
    assert.deepEqual(played.adsAfterEnd, [], `${what}: ads after the break in ${played.segments.join(' ')}`);
    assert.equal(live.at(-1), LAST, `${what}: the player is left behind the live`);
}

const none: Ads = { from: 0, length: 0 };

describe('a whole ad break, as a player plays it', () => {
    test('with an ad-free backup, no ad is played and nothing is repeated or skipped', async (t) => {
        const played = await play(t, 15, { embed: none, popout: none });
        assertInOrder(played, 'ad-free backup');
        assert.equal(liveNumbers(played).length, LAST - AD_FROM + 6);
    });

    test('a short ad with no ad-free source is skipped: no ad, no live segment twice', async (t) => {
        for (const length of [3, 4, 5]) {
            const played = await play(t, length, null);
            assertInOrder(played, `${length} segments`);
            assert.ok(!played.segments.some((name) => name.startsWith('ad')), played.segments.join(' '));
        }
    });

    test('so it is when the player asks for no playlist as the live comes back', async (t) => {
        const played = await play(t, 4, null, (end) => end !== AD_FROM + 4);
        assertInOrder(played, 'late refresh');
        assert.ok(!played.segments.some((name) => name.startsWith('ad')), played.segments.join(' '));
        assert.ok(played.segments.includes(`L${AD_FROM + 4}`), 'the first live segment after the ad is played');
    });

    test('an ad left in after the hold goes on to the live, with nothing skipped after it', async (t) => {
        for (const length of [8, 10, 15]) {
            const played = await play(t, length, null);
            assertInOrder(played, `${length} segments`);
            const live = liveNumbers(played).filter((n) => n >= AD_FROM);
            assert.equal(live[0], AD_FROM + length);
            assert.equal(live.length, LAST - AD_FROM - length + 1);
        }
    });

    test('a player whose backup gets an ad goes back to its own live, not to the end of its own ad', async (t) => {
        const played = await play(t, 8, { embed: { from: 26, length: 15 }, popout: { from: 26, length: 15 } });
        assertInOrder(played, 'backup in an ad');
        assert.ok(!played.segments.some((name) => name.startsWith('ad')), played.segments.join(' '));
        assert.ok(played.segments.includes(`L${AD_FROM + 8}`), 'the first live segment after the ad is played');
    });

    test('whenever and however long the backups have ads of their own', async (t) => {
        for (const length of [4, 8, 15]) {
            for (const embedLength of [0, 4, 8, 15]) {
                for (const popoutLength of [4, 8, 15]) {
                    for (let shift = -2; shift < 10; shift++) {
                        const backups: Backups = {
                            embed: { from: AD_FROM + shift, length: embedLength },
                            popout: { from: AD_FROM + ((shift + 7) % 12) - 2, length: popoutLength },
                        };
                        const played = await play(t, length, backups);
                        assertInOrder(played, `${length} segments, backups ${JSON.stringify(backups)}`);
                        const what = JSON.stringify({ length, backups });
                        const live = liveNumbers(played);
                        if (embedLength === 0) {
                            assert.ok(!played.segments.some((s) => s.startsWith('ad')), what);
                        }
                        for (let n = live[0]!; n < AD_FROM; n++) assert.ok(live.includes(n), `${what}: skipped L${n}`);
                        for (let n = AD_FROM + length + 10; n <= LAST; n++)
                            assert.ok(live.includes(n), `${what}: skipped L${n}`);
                    }
                }
            }
        }
    });
});
