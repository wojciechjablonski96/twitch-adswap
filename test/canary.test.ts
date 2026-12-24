import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { checkChannel, checkIvsRoute, masterUrl, report, runCanary, segments, type Check } from '../scripts/canary.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { AD_PLAYLIST, CLEAN_PLAYLIST } from './fixtures.ts';

interface FakeOptions {
    top?: string[] | 'error';
    /** Channels whose usher master answers 404 (offline). */
    offline?: string[];
    /** Media playlist of each player type; default: AD_PLAYLIST for site, CLEAN_PLAYLIST for the backups. */
    media?: Record<string, string>;
    /** Player types whose token request fails. */
    noToken?: string[];
    masterHeight?: number;
}

function fakeFetch(options: FakeOptions = {}): typeof fetch {
    return async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname === 'gql.twitch.tv') {
            const body = JSON.parse(String(init?.body)) as { query: string; variables?: { playerType: string } };
            if (!body.variables) {
                if (options.top === 'error') return new Response('', { status: 503 });
                const logins = options.top ?? ['chan1', 'chan2'];
                return Response.json({
                    data: { streams: { edges: logins.map((login) => ({ node: { broadcaster: { login } } })) } },
                });
            }
            const type = body.variables.playerType;
            if (options.noToken?.includes(type)) return new Response('', { status: 500 });
            return Response.json({ data: { streamPlaybackAccessToken: { value: type, signature: 's' } } });
        }
        if (url.hostname === 'usher.ttvnw.net') {
            const channel = /hls\/([^.]+)\.m3u8/.exec(url.pathname)![1]!;
            if (options.offline?.includes(channel)) return new Response('', { status: 404 });
            const height = options.masterHeight ?? 720;
            return new Response(
                `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x${height},FRAME-RATE=30\n` +
                    `https://weaver/${url.searchParams.get('token')}.m3u8\n`,
            );
        }
        const type = /weaver\/(.+)\.m3u8/.exec(url.href)![1]!;
        const text = options.media?.[type] ?? (type === 'site' ? AD_PLAYLIST : CLEAN_PLAYLIST);
        return new Response(text);
    };
}

const levels = (checks: readonly Check[]) => checks.map((c) => c.level);

describe('checkIvsRoute', () => {
    const answer =
        (body: unknown, status = 200): typeof fetch =>
        async () =>
            Response.json(body, { status });
    const check = (fetch: typeof globalThis.fetch) => checkIvsRoute(fetch, DEFAULT_CONFIG.clientId, ['a', 'b']);

    test('is ok while no channel has an IVS playlist', async () => {
        let query = '';
        const checks = await check(async (_input, init) => {
            query = (JSON.parse(String(init?.body)) as { query: string }).query;
            return Response.json({ data: { c0: { ivsPlayback: null }, c1: null } });
        });
        assert.deepEqual(levels(checks), ['ok']);
        assert.match(query, /c0: streamPlaybackAccessToken\(channelName: "a"/);
        assert.match(query, /c1: streamPlaybackAccessToken\(channelName: "b"/);
    });

    test('fails when a channel has one, and names its host but not its token', async () => {
        const playbackURL = 'https://x.playback.live-video.net/api/video/v1/b.m3u8?token=secret';
        const checks = await check(
            answer({ data: { c0: { ivsPlayback: null }, c1: { ivsPlayback: { playbackURL } } } }),
        );
        assert.deepEqual(levels(checks), ['fail']);
        assert.match(checks[0]!.message, /b \(x\.playback\.live-video\.net\)/);
        assert.doesNotMatch(checks[0]!.message, /secret/);
    });

    test('asks for no more channels than Twitch takes in one query', async () => {
        let query = '';
        const logins = Array.from({ length: 30 }, (_, i) => `chan${i}`);
        await checkIvsRoute(
            async (_input, init) => {
                query = String(init?.body);
                return Response.json({});
            },
            DEFAULT_CONFIG.clientId,
            logins,
        );
        assert.equal(query.split('streamPlaybackAccessToken').length - 1, 15);
    });

    test('only warns when it cannot tell', async () => {
        const down: typeof fetch = async () => {
            throw new Error('network down');
        };
        const refused = answer({ errors: [{ message: 'Cannot query field "ivsPlayback"' }] });
        for (const fetch of [answer({}, 503), refused, answer({ data: { c0: null, c1: null } }), down]) {
            assert.deepEqual(levels(await check(fetch)), ['warn']);
        }
    });
});

describe('canary', () => {
    test('masterUrl points to usher, which the worker recognises', () => {
        assert.match(masterUrl('abc'), /^https:\/\/usher\.ttvnw\.net\/api\/channel\/hls\/abc\.m3u8\?/);
    });

    test('segments counts EXTINF lines and the ones titled live', () => {
        assert.deepEqual(segments(AD_PLAYLIST), { total: 2, live: 1 });
        assert.deepEqual(segments(CLEAN_PLAYLIST), { total: 1, live: 1 });
    });

    test('all good: site with ads, every backup ad-free', async () => {
        const checks = await runCanary({ fetch: fakeFetch() });
        assert.ok(
            checks.every((c) => c.level === 'ok'),
            JSON.stringify(checks),
        );
        assert.match(checks.at(-1)!.message, /chan1: the site stream has ads; ad-free backups: embed, popout/);
        assert.equal(checks.length, 2 + DEFAULT_CONFIG.backupPlayers.length + 1);
    });

    test('skips an offline channel', async () => {
        const checks = await runCanary({ fetch: fakeFetch({ offline: ['chan1'] }) });
        assert.ok(checks[0]!.message.startsWith('chan2:'));
    });

    test('fails when no channel can be played', async () => {
        const checks = await runCanary({
            fetch: fakeFetch({ offline: ['a', 'b', 'c', 'd'] }),
            channels: ['a', 'b', 'c', 'd'],
        });
        assert.deepEqual(levels(checks), ['fail']);
        assert.match(checks[0]!.message, /tried: a, b, c\)/);
    });

    test('fails when the live channels cannot be listed', async () => {
        const failed = await runCanary({ fetch: fakeFetch({ top: 'error' }) });
        assert.match(failed[0]!.message, /cannot list live channels: Error: top streams query answered 503/);
        const none = await runCanary({ fetch: fakeFetch({ top: [] }) });
        assert.match(none[0]!.message, /tried: no live channel/);
    });

    test('fails a backup whose token is refused', async () => {
        const checks = await runCanary({ fetch: fakeFetch({ noToken: ['embed'] }) });
        const failed = checks.filter((c) => c.level === 'fail');
        assert.deepEqual(
            failed.map((c) => c.message),
            ['chan1 embed/web: no media playlist (token, master or media request failed)'],
        );
    });

    test('reports the error of a request that throws', async () => {
        const base = fakeFetch();
        const throwing: typeof fetch = async (input, init) => {
            if (String(input) === 'https://weaver/popout.m3u8') throw new Error('network down');
            return base(input, init);
        };
        const checks = await runCanary({ fetch: throwing });
        assert.ok(checks.some((c) => c.level === 'fail' && c.message.startsWith('chan1 popout/web: no media')));
        assert.ok(
            checks.some((c) => c.level === 'warn' && /backup failed: popout Error: network down/.test(c.message)),
        );
    });

    test('fails ad segments that no marker sees', async () => {
        const media = { site: '#EXTM3U\n#EXTINF:2.000,Amazon\nhttps://ad.ts\n#EXTINF:2.000,live\nhttps://live.ts' };
        const checks = await runCanary({ fetch: fakeFetch({ media }) });
        assert.ok(checks.some((c) => c.level === 'fail' && /1 of 2 segments are not titled live/.test(c.message)));
        assert.ok(checks.some((c) => c.level === 'warn' && /no ad right now/.test(c.message)));
    });

    test('fails a playlist with no segment, or none titled live', async () => {
        const media = { embed: '#EXTM3U\n', popout: '#EXTM3U\n#EXTINF:2.000,\nhttps://x.ts' };
        const checks = await runCanary({ fetch: fakeFetch({ media }) });
        const failed = checks.filter((c) => c.level === 'fail').map((c) => c.message);
        assert.deepEqual(failed, [
            'chan1 embed/web: media playlist has no #EXTINF segment',
            'chan1 popout/web: 1 of 1 segments are not titled live, but no ad marker matches',
        ]);
    });

    test('checkChannel returns null when the site stream cannot be fetched', async () => {
        assert.equal(await checkChannel('c', fakeFetch({ offline: ['c'] }), DEFAULT_CONFIG), null);
    });

    test('warns when every backup has ads', async () => {
        const media = Object.fromEntries(DEFAULT_CONFIG.backupPlayers.map((p) => [p.playerType, AD_PLAYLIST]));
        const checks = await runCanary({ fetch: fakeFetch({ media }) });
        assert.ok(checks.some((c) => c.level === 'warn' && /no backup is ad-free/.test(c.message)));
        assert.ok(!checks.some((c) => c.level === 'fail'));
    });

    test('fails a master whose variants have no height', async () => {
        const checks = await runCanary({ fetch: fakeFetch({ masterHeight: 0 }) });
        assert.equal(checks[0]!.level, 'fail');
    });

    test('report lists the checks with an icon each', () => {
        const text = report([
            { level: 'ok', message: 'a' },
            { level: 'warn', message: 'b' },
            { level: 'fail', message: 'c' },
        ]);
        assert.equal(text, '## Twitch canary\n\n- ✅ a\n- ⚠️ b\n- ❌ c\n');
    });
});
