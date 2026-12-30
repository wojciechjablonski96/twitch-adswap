import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { captureGqlHeaders } from '../src/page/gql-headers.ts';
import { hookWorkerConstructor, WORKER_BLOB_TTL_MS, type WorkerHookOptions } from '../src/page/worker-hook.ts';
import type { GqlHeaders, WorkerEvent } from '../src/messages.ts';

const GQL_URL = 'https://gql.twitch.tv/gql';

describe('captureGqlHeaders', () => {
    function setup(sendAuthorization?: boolean) {
        const seen: string[] = [];
        const changes: GqlHeaders[] = [];
        const win = {
            fetch: (async (input: RequestInfo | URL) => {
                seen.push(String(input instanceof Request ? input.url : input));
                return new Response('ok');
            }) as typeof fetch,
        };
        const getHeaders = captureGqlHeaders(win, (headers) => changes.push(headers), sendAuthorization);
        return { win, seen, changes, getHeaders };
    }

    test('records the GQL headers from init, whatever the input type', async () => {
        const { win, seen, changes, getHeaders } = setup();
        await win.fetch(GQL_URL, { headers: { 'Client-Integrity': 'a' } });
        await win.fetch(new URL(GQL_URL), { headers: { 'X-Device-Id': 'b' } });
        await win.fetch(GQL_URL, { headers: { 'X-Device-Id': 'b' } }); // unchanged: no callback

        assert.deepEqual(getHeaders(), { 'Client-Integrity': 'a', 'X-Device-Id': 'b' });
        assert.equal(changes.length, 2);
        assert.equal(seen.length, 3);
    });

    test('reads the headers of a Request when init has none', async () => {
        const { win, getHeaders } = setup();
        await win.fetch(new Request(GQL_URL, { headers: { 'Client-Version': 'v1' } }));
        assert.deepEqual(getHeaders(), { 'Client-Version': 'v1' });
    });

    test('ignores other URLs and never breaks the request', async () => {
        const { win, seen, changes } = setup();
        await win.fetch('https://example.com/', { headers: { 'Client-Integrity': 'x' } });
        await win.fetch(GQL_URL, { headers: { 'bad header name': 'x' } });
        assert.deepEqual(changes, []);
        assert.equal(seen.length, 2);
    });

    test('takes headers only from requests to gql.twitch.tv/gql, by host and path', async () => {
        const { win, seen, changes } = setup();
        const others = [
            'https://example.com/?next=https://gql.twitch.tv/gql',
            'https://example.com/gql.twitch.tv/gql',
            'https://gql.twitch.tv.example.com/gql',
            'https://gql.twitch.tv@example.com/gql',
            'https://gql.twitch.tv/gqlx',
            'https://gql.twitch.tv/other?to=gql.twitch.tv/gql',
            '/gql.twitch.tv/gql', // relative: a path of the page's own host
            'https://[gql.twitch.tv/gql', // not a URL
        ];
        for (const url of others) await win.fetch(url, { headers: { 'Client-Integrity': 'x' } });
        assert.deepEqual(changes, []);
        assert.deepEqual(seen, others);
    });

    test('recognizes a GQL request whatever form its URL has', async () => {
        const inputs = [
            `${GQL_URL}?a=1`,
            '//gql.twitch.tv/gql',
            'HTTPS://GQL.TWITCH.TV:443/gql',
            new URL(GQL_URL),
            new Request(GQL_URL),
        ];
        for (const input of inputs) {
            const { win, getHeaders } = setup();
            await win.fetch(input, { headers: { 'Client-Integrity': 'a' } });
            assert.deepEqual(getHeaders(), { 'Client-Integrity': 'a' }, String(input));
        }
    });

    test('leaves the login token alone unless sendAuthorization is on', async () => {
        const { win, changes, getHeaders } = setup();
        await win.fetch(GQL_URL, { headers: { Authorization: 'OAuth secret' } });
        assert.deepEqual(changes, []);
        await win.fetch(GQL_URL, { headers: { Authorization: 'OAuth secret', 'X-Device-Id': 'b' } });
        assert.deepEqual(changes, [{ 'X-Device-Id': 'b' }]);
        assert.deepEqual(getHeaders(), { 'X-Device-Id': 'b' });
    });

    test('captures the login token with sendAuthorization on', async () => {
        const { win, changes, getHeaders } = setup(true);
        await win.fetch(GQL_URL, { headers: { Authorization: 'OAuth secret' } });
        assert.deepEqual(changes, [{ Authorization: 'OAuth secret' }]);
        assert.deepEqual(getHeaders(), { Authorization: 'OAuth secret' });
    });
});

class FakeWorker extends EventTarget {
    static readonly created: FakeWorker[] = [];
    readonly posted: unknown[] = [];
    terminated = false;
    failPost = false;

    readonly url: string | URL;

    constructor(url: string | URL) {
        super();
        this.url = url;
        FakeWorker.created.push(this);
    }

    postMessage(message: unknown): void {
        if (this.failPost) throw new Error('worker is gone');
        this.posted.push(message);
    }

    terminate(): void {
        this.terminated = true;
    }

    receive(data: unknown): boolean {
        const event = new MessageEvent('message', { data });
        let reachedTwitch = false;
        this.addEventListener('message', () => (reachedTwitch = true));
        this.dispatchEvent(event);
        return reachedTwitch;
    }
}

describe('hookWorkerConstructor', () => {
    const TWITCH_BLOB = 'blob:https://www.twitch.tv/uuid';
    let xhrFails = false;
    let realXhr: unknown;

    beforeEach(() => {
        FakeWorker.created.length = 0;
        xhrFails = false;
        realXhr = (globalThis as Record<string, unknown>).XMLHttpRequest;
        (globalThis as Record<string, unknown>).XMLHttpRequest = class {
            responseText = '';
            mimeType = '';
            open() {}
            overrideMimeType(type: string) {
                this.mimeType = type;
            }
            send() {
                // Firefox parses an answer with no type as XML, and reports an error in the console.
                assert.match(this.mimeType, /^text\/plain/);
                if (xhrFails) throw new Error('blob revoked');
                this.responseText = '/* twitch worker */';
            }
        };
    });

    afterEach(() => {
        (globalThis as Record<string, unknown>).XMLHttpRequest = realXhr;
    });

    function setup(headers: GqlHeaders = {}) {
        const events: WorkerEvent[] = [];
        const logs: unknown[][] = [];
        const timers: [() => void, number][] = [];
        const win = { Worker: FakeWorker as unknown as typeof Worker };
        const options: WorkerHookOptions = {
            config: DEFAULT_CONFIG,
            workerCode: '/* adswap */',
            getHeaders: () => headers,
            onEvent: (event) => events.push(event),
            log: (...args: unknown[]) => logs.push(args),
            later: (run, ms) => timers.push([run, ms]),
        };
        const hook = hookWorkerConstructor(win, options);
        return { win, hook, events, logs, timers };
    }

    test("patches Twitch's player worker and filters our messages", async () => {
        const { win, events, logs } = setup({ 'X-Device-Id': 'd' });
        const worker = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;

        const url = String(worker.url);
        assert.ok(url.startsWith('blob:'));
        const source = await (await fetch(url)).text();
        assert.ok(source.endsWith('/* adswap */\n/* twitch worker */'));
        assert.deepEqual(worker.posted, [{ __adswap: 'headers', headers: { 'X-Device-Id': 'd' } }]);
        assert.equal(logs.length, 1);

        assert.equal(worker.receive({ __adswap: 'ad-start', channel: 'c' }), false);
        assert.equal(worker.receive({ other: 'twitch message' }), true);
        assert.equal(worker.receive({ __adswap: 'unknown', channel: 'c' }), false);
        assert.deepEqual(events, [{ __adswap: 'ad-start', channel: 'c' }]);
    });

    test('frees the patched worker blob once the worker has started', async () => {
        const { win, timers } = setup();
        const worker = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        const url = String(worker.url);
        assert.ok(await (await fetch(url)).text());
        assert.deepEqual(
            timers.map(([, ms]) => ms),
            [WORKER_BLOB_TTL_MS],
        );
        timers[0]![0]();
        await assert.rejects(fetch(url));
    });

    test('keeps the playlists the worker captures, and passes them on as no event', () => {
        const g = globalThis as { __adswapCapture?: unknown[] };
        delete g.__adswapCapture;
        const { win, events } = setup();
        const worker = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        const playlist = { player: 1, channel: 'c', url: 'u', at: 0, ads: true, text: '#EXTM3U' };
        worker.receive({ __adswap: 'capture', playlist });
        worker.receive({ __adswap: 'capture', playlist: { text: 'not a playlist' } });
        assert.deepEqual(g.__adswapCapture, [playlist]);
        assert.deepEqual(events, []);
        delete g.__adswapCapture;
    });

    test('leaves other workers alone', () => {
        const { win, hook } = setup({ 'X-Device-Id': 'd' });
        const worker = new win.Worker('https://example.com/worker.js') as unknown as FakeWorker;
        assert.equal(worker.url, 'https://example.com/worker.js');
        hook.broadcastHeaders({ 'Client-Version': 'v' });
        assert.deepEqual(worker.posted, []);
    });

    test('starts the worker unfiltered when its source cannot be read', (t) => {
        t.mock.method(console, 'warn', () => {});
        xhrFails = true;
        const { win } = setup();
        const worker = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        assert.equal(worker.url, TWITCH_BLOB);
    });

    test('broadcasts headers to live workers only', () => {
        const { win, hook } = setup();
        const live = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        const gone = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        const ended = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        assert.deepEqual(live.posted, []); // no headers captured yet

        ended.terminate();
        assert.equal(ended.terminated, true);
        gone.failPost = true;

        const message = { __adswap: 'headers', headers: { 'Client-Version': 'v' } };
        hook.broadcastHeaders({ 'Client-Version': 'v' });
        gone.failPost = false;
        hook.broadcastHeaders({ 'Client-Version': 'v' });

        assert.deepEqual(live.posted, [message, message]);
        assert.deepEqual(gone.posted, []);
        assert.deepEqual(ended.posted, []);
    });

    test('a worker terminated during an ad break ends it for the page', () => {
        const { win, events } = setup();
        const worker = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        worker.receive({ __adswap: 'ad-start', channel: 'a' });
        worker.receive({ __adswap: 'ad-stripped', channel: 'a' });
        worker.receive({ __adswap: 'ad-start', channel: 'b' });
        worker.receive({ __adswap: 'ad-end', channel: 'b' });
        events.length = 0;
        worker.terminate();
        assert.deepEqual(events, [{ __adswap: 'ad-end', channel: 'a' }]);
        worker.terminate();
        assert.equal(events.length, 1);
    });

    test('a terminated worker does not end a break that a newer worker of the channel still has', () => {
        const { win, events } = setup();
        // On a player reload Twitch starts the new worker before it terminates the old one.
        const old = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        old.receive({ __adswap: 'ad-start', channel: 'a' });
        old.receive({ __adswap: 'ad-start', channel: 'b' });
        const fresh = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        fresh.receive({ __adswap: 'ad-start', channel: 'a' });
        events.length = 0;
        old.terminate();
        assert.deepEqual(events, [{ __adswap: 'ad-end', channel: 'b' }]);
        // The break is ended once no worker has it.
        fresh.terminate();
        assert.deepEqual(events.at(-1), { __adswap: 'ad-end', channel: 'a' });
    });

    test('a terminated worker ends its break when the newer worker of the channel has already ended it', () => {
        const { win, events } = setup();
        const old = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        old.receive({ __adswap: 'ad-start', channel: 'a' });
        const fresh = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        fresh.receive({ __adswap: 'ad-start', channel: 'a' });
        fresh.receive({ __adswap: 'ad-end', channel: 'a' });
        events.length = 0;
        old.terminate();
        assert.deepEqual(events, [{ __adswap: 'ad-end', channel: 'a' }]);
    });

    test('a page handler that throws is logged, and never reaches Twitch', () => {
        const logs: unknown[][] = [];
        const win = { Worker: FakeWorker as unknown as typeof Worker };
        hookWorkerConstructor(win, {
            config: DEFAULT_CONFIG,
            workerCode: '/* adswap */',
            getHeaders: () => ({}),
            onEvent: () => {
                throw new Error('banner broken');
            },
            log: (...args: unknown[]) => logs.push(args),
            later: () => {},
        });
        const worker = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        assert.doesNotThrow(() => worker.receive({ __adswap: 'ad-start', channel: 'a' }));
        assert.doesNotThrow(() => worker.receive({ __adswap: 'ad-start', channel: 'b' }));
        assert.doesNotThrow(() => worker.terminate());
        assert.equal(worker.terminated, true);
        // Both channels still get their ad-end, the second after the first has thrown.
        const failed = logs.filter(([line]) => line === 'could not handle a worker event:').map(([, type]) => type);
        assert.deepEqual(failed, ['ad-start', 'ad-start', 'ad-end', 'ad-end']);
    });

    test('a Worker that cannot be replaced is left alone, without breaking the page', () => {
        const win = {} as { Worker: typeof Worker };
        Object.defineProperty(win, 'Worker', { value: FakeWorker, configurable: false, writable: false });
        const warn = mock.method(console, 'warn', () => {});
        try {
            assert.doesNotThrow(() =>
                hookWorkerConstructor(win, {
                    config: DEFAULT_CONFIG,
                    workerCode: '/* adswap */',
                    getHeaders: () => ({}),
                    onEvent: () => {},
                    log: () => {},
                }),
            );
            assert.equal(win.Worker, FakeWorker);
            assert.equal(warn.mock.callCount(), 1);
        } finally {
            warn.mock.restore();
        }
    });

    test('cannot be undone by reassigning Worker', () => {
        const { win } = setup();
        const hooked = win.Worker;
        win.Worker = FakeWorker as unknown as typeof Worker;
        assert.equal(win.Worker, hooked);
        assert.notEqual(win.Worker, FakeWorker);
    });
});
