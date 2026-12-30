import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.ts';
import type { WorkerEvent } from '../src/messages.ts';
import { captureGqlHeaders } from '../src/page/gql-headers.ts';
import { hookPagePlaylists, PAGE_PLAYER_MS, type PagePlaylistsOptions } from '../src/page/page-playlists.ts';
import { GONE_MS, installWorkerHook } from '../src/worker/hook.ts';
import { AD_PLAYLIST, CLEAN_PLAYLIST, fakeScope, MAIN_MEDIA_URL, USHER_URL, type FakeTwitch } from './fixtures.ts';

describe('hookPagePlaylists', () => {
    function setup(
        overrides: Partial<FakeTwitch> = {},
        install = installWorkerHook,
        options: Partial<PagePlaylistsOptions> = {},
    ) {
        // Only its fake Twitch and its timers are used: the page has no worker scope.
        const { twitch, fetch, setTimeout, clearTimeout } = fakeScope(overrides);
        const events: WorkerEvent[] = [];
        const logs: unknown[][] = [];
        const calls: { self: unknown; input: unknown; init: unknown }[] = [];
        const win = {
            fetch: function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
                calls.push({ self: this, input, init });
                return fetch(input, init);
            } as typeof globalThis.fetch,
        };
        const twitchFetch = win.fetch.bind(win);
        let installs = 0;
        const getHeaders = captureGqlHeaders(win, (changed) => hook.sendHeaders(changed));
        const hook = hookPagePlaylists(win, {
            config: DEFAULT_CONFIG,
            install: (...args) => {
                installs++;
                install(...args);
            },
            twitchFetch,
            getHeaders,
            onEvent: (event) => events.push(event),
            log: (...args) => logs.push(args),
            showsChannel: () => true,
            timers: { setTimeout, clearTimeout },
            ...options,
        });
        const text = async (url: string) => (await win.fetch(url)).text();
        return { hook, win, twitch, events, logs, calls, text, getHeaders, installs: () => installs };
    }

    test('swaps the ads of a player that loads its playlists on the page', async () => {
        const { text, events } = setup();
        await text(USHER_URL);
        assert.equal(await text(MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.deepEqual(
            events.map((event) => event.__adswap),
            ['ad-start', 'ad-swapped'],
        );
    });

    test('a changed playlist keeps the URL it was asked for, which hls.js reads', async () => {
        const { win } = setup();
        assert.equal((await win.fetch(USHER_URL)).url, USHER_URL);
        assert.equal((await win.fetch(MAIN_MEDIA_URL)).url, MAIN_MEDIA_URL);
    });

    test('does nothing until the page asks for the playlist of a live', async () => {
        const { win, installs, calls } = setup();
        const init = { method: 'GET' };
        await win.fetch('https://example.com/a', init);
        await win.fetch(MAIN_MEDIA_URL); // no live known: not ours
        assert.equal(installs(), 0);
        assert.equal(calls[0]!.self, win);
        assert.equal(calls[0]!.init, init);
        await win.fetch(USHER_URL);
        await win.fetch(USHER_URL);
        assert.equal(installs(), 1);
    });

    test('passes video segments and other requests on untouched once installed', async () => {
        const { win, calls } = setup();
        await win.fetch(USHER_URL);
        const request = new URL('https://video.example/segment.ts');
        const init = { headers: { Range: 'bytes=0-1' } };
        await win.fetch(request, init);
        assert.equal(calls.at(-1)!.input, request);
        assert.equal(calls.at(-1)!.init, init);
    });

    test('gives the hook the GQL headers of the page, sent before it is installed or after', async () => {
        const { text, win, twitch } = setup({ gqlNeedsIntegrity: true });
        const pageGql = (headers: Record<string, string>) =>
            win.fetch('https://gql.twitch.tv/gql', {
                method: 'POST',
                headers,
                body: JSON.stringify({ variables: { playerType: 'page', platform: 'web' } }),
            });
        await pageGql({ 'X-Device-Id': 'viewer' });
        await text(USHER_URL);
        await pageGql({ 'Client-Integrity': 'token' });
        assert.equal(await text(MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        const last = twitch.gqlHeaders.at(-1)!;
        assert.equal(last.get('Client-Integrity'), 'token');
        assert.equal(last.get('X-Device-Id'), 'viewer');
    });

    test('headers that no later request changes still reach the hook', async () => {
        const { text, win } = setup({ gqlNeedsIntegrity: true });
        await win.fetch('https://gql.twitch.tv/gql', {
            method: 'POST',
            headers: { 'Client-Integrity': 'token' },
            body: JSON.stringify({ variables: { playerType: 'page', platform: 'web' } }),
        });
        await text(USHER_URL);
        assert.equal(await text(MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    });

    test("the made-up device of the hook's backup tokens is not taken for the viewer's", async () => {
        const { text, twitch, getHeaders } = setup({ gqlNeedsDevice: true });
        await text(USHER_URL);
        assert.equal(await text(MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.ok(twitch.gqlHeaders.some((headers) => headers.has('X-Device-Id')));
        assert.deepEqual(getHeaders(), {});
    });

    test('an install that fails leaves the page as it was', async () => {
        const { text, logs, installs } = setup({}, () => {
            throw new Error('boom');
        });
        await text(USHER_URL);
        assert.equal(await text(MAIN_MEDIA_URL), AD_PLAYLIST);
        await text(USHER_URL);
        assert.equal(installs(), 1);
        assert.ok(logs.some((args) => args.some((arg) => String(arg).includes('boom'))));
    });

    test('an error in the page is logged and never breaks the playlist', async () => {
        let thrown = 0;
        const { text, logs } = setup({}, installWorkerHook, {
            onEvent: () => {
                thrown++;
                throw new Error('page');
            },
        });
        await text(USHER_URL);
        assert.equal(await text(MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.ok(thrown > 0);
        assert.equal(logs.filter((args) => args.some((arg) => String(arg).includes('Error: page'))).length, thrown);
    });

    test('a preview of another channel does not end the break of the channel the page shows', async () => {
        const { text, events } = setup({}, installWorkerHook, { showsChannel: (channel) => channel === 'somechannel' });
        await text(USHER_URL);
        await text(MAIN_MEDIA_URL);
        await text(USHER_URL.replace('somechannel', 'preview'));
        assert.ok(!events.some((event) => event.__adswap === 'ad-end'));
    });

    test('moving to another channel ends the break of the last one', async () => {
        const { text, events } = setup({}, installWorkerHook, { showsChannel: (channel) => channel === 'next' });
        await text(USHER_URL);
        await text(MAIN_MEDIA_URL);
        await text(USHER_URL.replace('somechannel', 'next'));
        assert.deepEqual(events.at(-1), { __adswap: 'ad-end', channel: 'somechannel' });
    });

    test("a worker's events are left out once the main player loads its playlists on the page", async () => {
        const { hook, text } = setup();
        const passed: WorkerEvent[] = [];
        const fromWorker = hook.workerEvents((event) => passed.push(event));
        const stall: WorkerEvent = { __adswap: 'reload-player', channel: 'somechannel', stalledSince: 1 };
        fromWorker(stall);
        // A master alone can be a prefetch for the player of a worker.
        await text(USHER_URL);
        fromWorker(stall);
        assert.equal(passed.length, 2);
        await text(MAIN_MEDIA_URL);
        fromWorker(stall);
        assert.equal(passed.length, 2);
    });

    test('a playlist that is not of a live on the page leaves the events of the workers alone', async () => {
        const { hook, text } = setup();
        const passed: WorkerEvent[] = [];
        await text(USHER_URL);
        await text('https://usher.ttvnw.net/vod/123.m3u8');
        await text('https://weaver/other.m3u8');
        hook.workerEvents((event) => passed.push(event))({ __adswap: 'ad-start', channel: 'somechannel' });
        assert.equal(passed.length, 1);
    });

    test('the events of the workers are back when the page stops loading the live', async () => {
        let now = 0;
        const { hook, text } = setup({}, installWorkerHook, { now: () => now });
        const passed: WorkerEvent[] = [];
        const fromWorker = hook.workerEvents((event) => passed.push(event));
        await text(USHER_URL);
        await text(MAIN_MEDIA_URL);
        now = PAGE_PLAYER_MS;
        fromWorker({ __adswap: 'ad-start', channel: 'somechannel' });
        assert.equal(passed.length, 0);
        now++;
        fromWorker({ __adswap: 'ad-start', channel: 'somechannel' });
        assert.equal(passed.length, 1);
    });

    /** A page on a live, with a second channel whose master names another media playlist. */
    async function twoChannels() {
        const clock = { now: 0 };
        const next = USHER_URL.replace('somechannel', 'next');
        const { fetch } = fakeScope();
        const page = setup({}, installWorkerHook, {
            now: () => clock.now,
            twitchFetch: async (input, init) =>
                input === next ? new Response('#EXTM3U\nhttps://weaver/next.m3u8\n') : fetch(input, init),
        });
        const passed: WorkerEvent[] = [];
        const fromWorker = page.hook.workerEvents((event) => passed.push(event));
        const workerStall = () => fromWorker({ __adswap: 'reload-player', channel: 'next', stalledSince: 1 });
        await page.text(USHER_URL);
        return { ...page, clock, passed, workerStall, loadNext: () => page.text(next) };
    }

    test('the media playlists of a live long gone are forgotten when another is loaded', async () => {
        const { text, clock, passed, workerStall, loadNext } = await twoChannels();
        clock.now = GONE_MS;
        await loadNext();
        await text(MAIN_MEDIA_URL);
        workerStall();
        assert.equal(passed.length, 1);
    });

    test('all the media playlists of a live still played are kept, whichever one is asked for', async () => {
        const { text, clock, passed, workerStall, loadNext } = await twoChannels();
        clock.now = GONE_MS - 1;
        await text(MAIN_MEDIA_URL);
        clock.now += GONE_MS - 1;
        await loadNext();
        // A change of quality, to one not asked for since the master was loaded.
        await text('https://weaver/main480.m3u8');
        workerStall();
        assert.equal(passed.length, 0);
    });

    test("the end of a worker's break is passed on if its start was, and only then", async () => {
        const { hook, text } = setup();
        const passed: WorkerEvent[] = [];
        const fromWorker = hook.workerEvents((event) => passed.push(event));
        fromWorker({ __adswap: 'ad-start', channel: 'somechannel' });
        await text(USHER_URL);
        await text(MAIN_MEDIA_URL);
        fromWorker({ __adswap: 'ad-end', channel: 'other' });
        fromWorker({ __adswap: 'ad-end', channel: 'somechannel' });
        fromWorker({ __adswap: 'ad-end', channel: 'somechannel' });
        assert.deepEqual(passed.slice(1), [{ __adswap: 'ad-end', channel: 'somechannel' }]);
    });

    test('a playlist request the player gave up on is rejected, as by fetch', async () => {
        const { win, text } = setup();
        await text(USHER_URL);
        const controller = new AbortController();
        const answer = win.fetch(MAIN_MEDIA_URL, { signal: controller.signal });
        controller.abort();
        await assert.rejects(answer, { name: 'AbortError' });
    });

    test('so is one whose signal is in a Request, as hls.js makes them', async () => {
        const { win, text } = setup();
        await text(USHER_URL);
        const controller = new AbortController();
        const answer = win.fetch(new Request(MAIN_MEDIA_URL, { signal: controller.signal }));
        controller.abort();
        await assert.rejects(answer, { name: 'AbortError' });
    });
});
