// The wiring of page/install.ts, on a fake page: what `installAdSwap` installs, and where the events go.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import { CAPTURE_STORAGE_KEY, DEBUG_STORAGE_KEY, DEFAULT_CONFIG, PREROLL_SWAP_STORAGE_KEY } from '../src/config.ts';
import type { Config } from '../src/config.ts';
import type { WorkerEvent } from '../src/messages.ts';
import { bannerText, TWITCH_AD_UI_CSS, TWITCH_DISPLAY_AD_CSS, TWITCH_PREROLL_UI_CSS } from '../src/page/banner.ts';
import { installAdSwap, type InstallDeps } from '../src/page/install.ts';
import { MAIN_VIDEO_SELECTOR, PBYP_MIRROR_TEXT, PBYP_VIDEO_SELECTOR } from '../src/page/pbyp-mirror.ts';
import { AD_UI_CHECK_MS } from '../src/page/player.ts';
import { fakeScope, FakeWorker, fakeVideo, MAIN_MEDIA_URL, USHER_URL, type FakeTwitch } from './fixtures.ts';

const TWITCH_BLOB = 'blob:https://www.twitch.tv/uuid';
const GQL_URL = 'https://gql.twitch.tv/gql';
const BANNER_HOST = '.video-player__container, .video-player';
const START: WorkerEvent = { __adswap: 'ad-start', channel: 'shown' };

interface FakeElement {
    textContent: string;
    style: { cssText: string };
    isConnected: boolean;
    remove(): void;
}

/** A Twitch page with a player: its notice, its styles, its videos and its input listeners. */
function fakeDocument() {
    const banners: FakeElement[] = [];
    const styles: FakeElement[] = [];
    const listeners = new Map<string, (event: Event) => void>();
    const main = fakeVideo();
    const small = fakeVideo();
    const into = (list: FakeElement[]) => ({
        appendChild: (el: FakeElement) => {
            el.isConnected = true;
            list.push(el);
        },
    });
    const host = into(banners);
    const createElement = (tag: string) => {
        if (tag === 'video') return Object.assign(fakeVideo(), { isConnected: false });
        const el: FakeElement = {
            textContent: '',
            style: { cssText: '' },
            isConnected: false,
            remove() {
                el.isConnected = false;
                for (const list of [banners, styles]) if (list.includes(el)) list.splice(list.indexOf(el), 1);
            },
        };
        return el;
    };
    const doc = {
        hidden: false,
        head: into(styles),
        createElement,
        querySelector: (selector: string) => {
            if (selector === BANNER_HOST) return host;
            if (selector === MAIN_VIDEO_SELECTOR) return main;
            return selector === PBYP_VIDEO_SELECTOR ? small : null;
        },
        querySelectorAll: () => [],
        addEventListener: (type: string, listener: (event: Event) => void) => listeners.set(type, listener),
        removeEventListener: () => {},
    };
    return {
        doc,
        main,
        listeners,
        banner: () => banners.at(-1)?.textContent ?? null,
        styles: () => styles.map((style) => style.textContent),
    };
}

interface Setup {
    url?: string;
    storage?: Record<string, string>;
    defaults?: Partial<Config>;
    twitch?: Partial<FakeTwitch>;
    deps?: Partial<InstallDeps>;
    page?: ReturnType<typeof fakeDocument>;
}

function setup({ url = 'https://www.twitch.tv/shown', storage = {}, defaults, twitch, deps, page }: Setup = {}) {
    const dom = page ?? fakeDocument();
    const fake = fakeScope(twitch);
    const requests: string[] = [];
    const win = {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
            const asked = String(input instanceof Request ? input.url : input);
            requests.push(asked);
            // The site's own GQL requests, apart from the hook's requests for backup tokens (POST).
            return asked === GQL_URL && init?.method !== 'POST' ? new Response('{}') : fake.fetch(input, init);
        }) as typeof fetch,
        Worker: FakeWorker as unknown as typeof Worker,
    } as InstallDeps['win'];
    const realFetch = win.fetch;
    const location = { hostname: new URL(url).hostname, href: url };
    installAdSwap({
        win,
        doc: dom.doc as unknown as Document,
        location,
        storage: () => ({ getItem: (key) => storage[key] ?? null }),
        workerCode: '/* adswap */',
        version: '9.9.9',
        defaults: { ...DEFAULT_CONFIG, ...defaults },
        ...deps,
    });
    const newWorker = () => new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
    return { ...dom, win, realFetch, location, requests, newWorker, twitch: fake.twitch };
}

/** The config the patched worker was started with. */
async function workerConfig(worker: FakeWorker): Promise<Config> {
    const source = await (await fetch(String(worker.url))).text();
    return JSON.parse(source.slice(source.indexOf('{'), source.indexOf(';\n'))) as Config;
}

let info: unknown[][] = [];
let warned: unknown[] = [];
let logged: unknown[] = [];
let realXhr: unknown;

beforeEach(() => {
    info = [];
    warned = [];
    logged = [];
    // Without their time, the second argument of every AdSwap console message.
    mock.method(console, 'info', (prefix: string, _time: string, ...rest: unknown[]) => info.push([prefix, ...rest]));
    mock.method(console, 'warn', (_prefix: string, _time: string, what: unknown) => warned.push(what));
    mock.method(console, 'log', (_prefix: string, _time: string, what: unknown) => logged.push(what));
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    realXhr = (globalThis as Record<string, unknown>).XMLHttpRequest;
    (globalThis as Record<string, unknown>).XMLHttpRequest = class {
        responseText = '/* twitch worker */';
        open() {}
        overrideMimeType() {}
        send() {}
    };
});

afterEach(() => {
    (globalThis as Record<string, unknown>).XMLHttpRequest = realXhr;
    mock.timers.reset();
    mock.restoreAll();
});

describe('where AdSwap is installed', () => {
    test('on twitch.tv and its subdomains, once', () => {
        for (const url of ['https://twitch.tv/a', 'https://player.twitch.tv/?channel=a']) {
            const { win, realFetch, styles } = setup({ url });
            assert.equal(win.__twitchAdSwapInstalled, true);
            assert.notEqual(win.Worker, FakeWorker);
            assert.notEqual(win.fetch, realFetch);
            assert.deepEqual(styles(), [TWITCH_DISPLAY_AD_CSS]);
        }
    });

    /** A page of which nothing but its address may be read. */
    function untouched(url: string, installed?: boolean) {
        const fail = () => assert.fail('the page was touched');
        const win = { fetch: fail, Worker: FakeWorker, __twitchAdSwapInstalled: installed } as unknown;
        installAdSwap({
            win: win as InstallDeps['win'],
            doc: new Proxy({} as Document, { get: fail }),
            location: { hostname: new URL(url).hostname, href: url },
            storage: fail,
            workerCode: '/* adswap */',
            version: '9.9.9',
            defaults: DEFAULT_CONFIG,
        });
        assert.deepEqual(win, { fetch: fail, Worker: FakeWorker, __twitchAdSwapInstalled: installed });
    }

    test('not on another host', () => {
        for (const url of ['https://example.com/', 'https://nottwitch.tv/', 'https://twitch.tv.example.com/']) {
            untouched(url);
        }
    });

    test('not where it is already', () => {
        untouched('https://www.twitch.tv/shown', true);
    });
});

describe('a setup step that fails', () => {
    const fail = () => {
        throw new Error('broken page');
    };

    for (const [member, step] of [
        ['createElement', 'display ads'],
        ['querySelectorAll', 'separate video ads'],
        ['addEventListener', 'user input listener'],
    ] as const) {
        test(`is left out, and the Worker hook is still installed: ${step}`, async () => {
            const page = fakeDocument();
            Object.assign(page.doc, { [member]: fail });
            const { newWorker } = setup({ page });
            assert.deepEqual(warned, [`${step} setup failed:`]);
            assert.equal((await workerConfig(newWorker())).clientId, DEFAULT_CONFIG.clientId);
        });
    }

    test('GQL header capture: a page whose fetch cannot be replaced still gets the Worker hook', async () => {
        const win = { Worker: FakeWorker as unknown as typeof Worker } as InstallDeps['win'];
        Object.defineProperty(win, 'fetch', { value: async () => new Response(), writable: false });
        setup({ deps: { win } });
        assert.deepEqual(warned, ['GQL header capture setup failed:', 'page playlists setup failed:']);
        const worker = new win.Worker(TWITCH_BLOB) as unknown as FakeWorker;
        assert.deepEqual(worker.posted, []);
        assert.ok(await workerConfig(worker));
    });
});

describe('the config of the workers', () => {
    test('is the default one with no localStorage flag', async () => {
        const { newWorker } = setup();
        const { debug, capture, prerollSwap } = await workerConfig(newWorker());
        assert.deepEqual({ debug, capture, prerollSwap }, { debug: false, capture: false, prerollSwap: true });
        assert.deepEqual(info, []);
        assert.deepEqual(logged, []);
    });

    test('takes the debug, capture and prerollSwap flags of localStorage', async () => {
        const storage = { [DEBUG_STORAGE_KEY]: '1', [CAPTURE_STORAGE_KEY]: '1', [PREROLL_SWAP_STORAGE_KEY]: '0' };
        const { newWorker } = setup({ storage });
        const { debug, capture, prerollSwap } = await workerConfig(newWorker());
        assert.deepEqual({ debug, capture, prerollSwap }, { debug: true, capture: true, prerollSwap: false });
        assert.deepEqual(info, [
            [
                '[AdSwap]',
                'capturing playlists around ad breaks in __adswapCapture (signed URLs: do not share it publicly)',
            ],
        ]);
        assert.deepEqual(logged, ['player worker hooked']);
    });

    test('is the default one when localStorage cannot be read', async () => {
        const storage = () => {
            throw new Error('SecurityError');
        };
        const { newWorker } = setup({ deps: { storage } });
        const { debug, capture, prerollSwap } = await workerConfig(newWorker());
        assert.deepEqual({ debug, capture, prerollSwap }, { debug: false, capture: false, prerollSwap: true });
    });
});

describe('the events of the workers', () => {
    test('of the shown channel reach the banner and the log, and `ad-end` takes the banner down', () => {
        const { newWorker, banner, styles } = setup();
        const worker = newWorker();
        worker.receive(START);
        assert.equal(banner(), bannerText(START));
        worker.receive({ __adswap: 'ad-swapped', channel: 'shown', playerType: 'embed', preroll: true });
        assert.deepEqual(styles(), [TWITCH_DISPLAY_AD_CSS, TWITCH_AD_UI_CSS, TWITCH_PREROLL_UI_CSS]);
        worker.receive({ __adswap: 'ad-end', channel: 'shown' });
        assert.equal(banner(), null);
        assert.deepEqual(styles(), [TWITCH_DISPLAY_AD_CSS, TWITCH_PREROLL_UI_CSS]);
        assert.deepEqual(info, [
            ['[AdSwap v9.9.9]', 'ad detected on', 'shown'],
            ['[AdSwap]', 'ad break over on', 'shown'],
        ]);
    });

    test('of another channel are dropped, as the address says at the time', () => {
        const { newWorker, banner, location } = setup();
        const worker = newWorker();
        worker.receive({ __adswap: 'ad-start', channel: 'other' });
        assert.equal(banner(), null);
        assert.deepEqual(info, []);
        location.href = 'https://www.twitch.tv/other';
        worker.receive(START);
        assert.equal(banner(), null);
        worker.receive({ __adswap: 'ad-stripped', channel: 'other' });
        assert.equal(banner(), bannerText({ __adswap: 'ad-stripped', channel: 'other' }));
    });

    test('show no banner with `showBanner` off, and still hide the ad UI', () => {
        const { newWorker, banner, styles } = setup({ defaults: { showBanner: false } });
        const worker = newWorker();
        worker.receive({ __adswap: 'ad-swapped', channel: 'shown', playerType: 'embed' });
        assert.equal(banner(), null);
        assert.ok(styles().includes(TWITCH_AD_UI_CSS));
    });

    test('drive the picture-by-picture mirror, which tells the banner', async () => {
        const { newWorker, banner, main } = setup();
        const worker = newWorker();
        worker.receive(START);
        worker.receive({ __adswap: 'ad-free-player', channel: 'shown', available: true });
        worker.receive({ __adswap: 'ad-shown', channel: 'shown' });
        mock.timers.tick(250);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(main.overlays.length, 1);
        assert.equal(banner(), PBYP_MIRROR_TEXT);
    });
});

describe("a worker's reload request", () => {
    const debug = { storage: { [DEBUG_STORAGE_KEY]: '1' } };
    const stalled = (): WorkerEvent => ({ __adswap: 'reload-player', channel: 'shown', stalledSince: Date.now() });
    const LEFT_ALONE = 'stalled player left alone (paused by the user, background tab, or another channel)';
    // The fake page has no React: a reload that goes ahead stops at its root.
    const TRIED = 'reload: React root not found';

    function ask(run: ReturnType<typeof setup>, event: WorkerEvent): unknown {
        const worker = run.newWorker();
        logged.length = 0;
        run.doc.querySelector = () => null;
        worker.receive(event);
        return logged.at(-1);
    }

    test('reloads the player of a stalled page', () => {
        assert.equal(ask(setup(debug), stalled()), TRIED);
    });

    test('leaves it alone after an input of the user', () => {
        const run = setup(debug);
        run.listeners.get('pointerdown')!({ type: 'pointerdown' } as Event);
        assert.equal(ask(run, stalled()), LEFT_ALONE);
    });

    test('leaves it alone in a background tab', () => {
        const run = setup(debug);
        run.doc.hidden = true;
        assert.equal(ask(run, stalled()), LEFT_ALONE);
    });

    test('leaves it alone on another channel', () => {
        const run = setup(debug);
        run.location.href = 'https://www.twitch.tv/other';
        assert.equal(ask(run, stalled()), LEFT_ALONE);
    });

    test('checks the ad UI later, unless a new break started meanwhile', () => {
        const event: WorkerEvent = { __adswap: 'reload-player', channel: 'shown', ifAdUi: true };
        for (const newBreak of [false, true]) {
            const run = setup(debug);
            const worker = run.newWorker();
            worker.receive(event);
            if (newBreak) worker.receive(START);
            logged.length = 0;
            mock.timers.tick(AD_UI_CHECK_MS);
            assert.equal(logged.length > 0, !newBreak);
        }
    });
});

describe('the GQL headers of the page', () => {
    const headers = { 'X-Device-Id': 'd', Authorization: 'OAuth secret' };
    const message = (sent: object) => ({ __adswap: 'headers', headers: sent });

    test('are broadcast to the workers when they change, and given to the new ones', async () => {
        const { win, newWorker } = setup();
        const before = newWorker();
        await win.fetch(GQL_URL, { headers });
        await win.fetch(GQL_URL, { headers });
        assert.deepEqual(before.posted, [message({ 'X-Device-Id': 'd' })]);
        assert.deepEqual(newWorker().posted, [message({ 'X-Device-Id': 'd' })]);
    });

    test('carry the login token only with `sendAuthorization`', async () => {
        const { win, newWorker } = setup({ defaults: { sendAuthorization: true } });
        const worker = newWorker();
        await win.fetch(GQL_URL, { headers });
        assert.deepEqual(worker.posted, [message(headers)]);
    });
});

describe('a player that loads its playlists on the page', () => {
    test('gets the headers, its events reach the banner, and those of the workers are then left out', async () => {
        const { win, newWorker, banner, twitch } = setup({ twitch: { gqlNeedsIntegrity: true } });
        await win.fetch(USHER_URL.replace('somechannel', 'shown'));
        // Captured once the page's hook is installed.
        await win.fetch(GQL_URL, { headers: { 'Client-Integrity': 'i' } });
        await win.fetch(MAIN_MEDIA_URL);
        assert.equal(banner(), bannerText({ __adswap: 'ad-swapped', channel: 'shown', playerType: 'site' }));
        assert.equal(twitch.gqlHeaders.at(-1)!.get('Client-Integrity'), 'i');

        const shown = banner();
        newWorker().receive({ __adswap: 'ad-stripped', channel: 'shown' });
        assert.equal(banner(), shown);
    });
});
