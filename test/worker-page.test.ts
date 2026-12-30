// Plays whole ad breaks through the worker's hook and hands every event it posts to the page's handlers, with a real
// picture-by-picture mirror on a fake document: the page is tested on what the worker really sends.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.ts';
import type { WorkerEvent } from '../src/messages.ts';
import { bannerText } from '../src/page/banner.ts';
import { createPageEvents, type PageEvents } from '../src/page/events.ts';
import {
    createPbypMirror,
    MAIN_VIDEO_SELECTOR,
    PBYP_MIRROR_TEXT,
    PBYP_VIDEO_SELECTOR,
} from '../src/page/pbyp-mirror.ts';
import { installWorkerHook, MAX_STALL_RELOADS, PROBE_MS, STALL_TIMEOUT_MS } from '../src/worker/hook.ts';
import {
    AD_PLAYLIST,
    CLEAN_PLAYLIST,
    fakeScope,
    MAIN_MEDIA_URL,
    text,
    USHER_URL,
    type FakeTwitch,
} from './fixtures.ts';

/** A pre-roll: ads and no live segment. */
const ALL_ADS = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');

const withType = (type: string) =>
    USHER_URL.replace('token=orig', `token=${encodeURIComponent(JSON.stringify({ player_type: type }))}`);
const MAIN_MASTER_URL = withType('site');
const SMALL_MASTER_URL = withType('picture-by-picture');
const SMALL_MEDIA_URL = 'https://weaver/small360.m3u8';
const SMALL_MASTER =
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,FRAME-RATE=30.000,VIDEO="360p30"\n' +
    `${SMALL_MEDIA_URL}\n`;

const ADS_PLAY = bannerText({ __adswap: 'ad-shown', channel: 'somechannel' });

/** As much of a `<video>` as the mirror uses. */
function fakeVideo() {
    const video = {
        paused: false,
        videoWidth: 640,
        readyState: 4,
        muted: false,
        volume: 1,
        style: { cssText: '' },
        isConnected: true,
        overlays: [] as { isConnected: boolean }[],
        addEventListener: () => {},
        removeEventListener: () => {},
        after(overlay: { isConnected: boolean }) {
            overlay.isConnected = true;
            video.overlays.push(overlay);
        },
        remove: () => void (video.isConnected = false),
        play: () => Promise.resolve(),
        captureStream: () => ({ getTracks: () => [] }),
    };
    return video;
}

/** The worker hook and the page's handlers, wired as `page/main.ts` does. */
function setup(overrides: Partial<FakeTwitch>) {
    const scope = fakeScope(overrides);
    const small = { playlist: CLEAN_PLAYLIST };
    const twitchFetch = scope.fetch;
    scope.fetch = async (input, init) => {
        if (String(input) === SMALL_MASTER_URL) return new Response(SMALL_MASTER);
        if (String(input) === SMALL_MEDIA_URL) return new Response(small.playlist);
        return twitchFetch(input, init);
    };

    const main = fakeVideo();
    const smallVideo = fakeVideo();
    const doc = {
        addEventListener: () => {},
        removeEventListener: () => {},
        head: { appendChild: () => {} },
        querySelector: (selector: string) =>
            selector === MAIN_VIDEO_SELECTOR ? main : selector === PBYP_VIDEO_SELECTOR ? smallVideo : null,
        createElement: () => Object.assign(fakeVideo(), { isConnected: false, textContent: '' }),
    } as unknown as Document;
    const seen = {
        banner: null as string | null,
        adUiHidden: false,
        prerollUiHidden: false,
        reloads: 0,
    };
    const mirror = createPbypMirror(
        doc,
        () => {},
        (on) => page.onMirror(on),
    );
    const page: PageEvents = createPageEvents({
        log: () => {},
        showsChannel: () => true,
        mirror,
        reload: () => seen.reloads++,
        showBanner: (banner) => (seen.banner = banner),
        hideTwitchAdUi: (hide) => (seen.adUiHidden = hide),
        hidePrerollUi: (hide) => (seen.prerollUiHidden = hide),
        onBreak: () => {},
    });
    const post = scope.postMessage.bind(scope);
    scope.postMessage = (message) => {
        post(message);
        if ((message as { __adswap: string }).__adswap !== 'log') page.onEvent(message as WorkerEvent);
    };
    installWorkerHook(scope, DEFAULT_CONFIG);

    /** Lets the mirror start. */
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    return {
        scope,
        small,
        seen,
        mirrorOn: () => main.overlays.some((overlay) => overlay.isConnected),
        async load(master: string): Promise<void> {
            await text(scope, master);
        },
        async refresh(url: string): Promise<string> {
            const out = await text(scope, url);
            await settle();
            return out;
        },
    };
}

/** The main player shown a pre-roll whole, the small one ad-free and mirrored over it. */
async function preRoll() {
    const run = setup({ mainPlaylist: ALL_ADS, backupHasAds: true });
    await run.load(MAIN_MASTER_URL);
    await run.refresh(MAIN_MEDIA_URL);
    assert.equal(run.seen.banner, ADS_PLAY);
    assert.equal(run.mirrorOn(), false);
    await run.load(SMALL_MASTER_URL);
    await run.refresh(SMALL_MEDIA_URL);
    assert.equal(run.mirrorOn(), true);
    assert.equal(run.seen.banner, PBYP_MIRROR_TEXT);
    return run;
}

describe('the events of the worker, on the page', () => {
    beforeEach(() => mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-30T10:00:00Z') }));
    afterEach(() => mock.timers.reset());

    test('a mid-roll swapped to a backup', async () => {
        const run = setup({ mainHasAds: false });
        await run.load(MAIN_MASTER_URL);
        await run.refresh(MAIN_MEDIA_URL);
        assert.equal(run.seen.banner, null);

        run.scope.twitch.mainHasAds = true;
        await run.refresh(MAIN_MEDIA_URL);
        assert.equal(run.seen.banner, 'Ad blocked (backup stream: site)');
        assert.equal(run.seen.adUiHidden, true);
        assert.equal(run.seen.prerollUiHidden, false);
        assert.equal(run.mirrorOn(), false);

        run.scope.twitch.mainHasAds = false;
        await run.refresh(MAIN_MEDIA_URL);
        assert.equal(run.seen.banner, null);
        assert.equal(run.seen.adUiHidden, false);
    });

    test('a pre-roll shown whole, under the live of the small player', async () => {
        const run = await preRoll();
        assert.equal(run.seen.adUiHidden, false);

        run.scope.twitch.mainPlaylist = CLEAN_PLAYLIST;
        await run.refresh(MAIN_MEDIA_URL);
        assert.equal(run.seen.banner, null);
        // The mirror stays up a little longer: Twitch closes the small player.
        mock.timers.tick(20_000);
        assert.equal(run.mirrorOn(), false);
        assert.equal(run.seen.banner, null);
    });

    test('an ad on the small player takes down the mirror only, until the small player is ad-free again', async () => {
        const run = await preRoll();

        run.small.playlist = AD_PLAYLIST;
        await run.refresh(SMALL_MEDIA_URL);
        assert.equal(run.mirrorOn(), false);
        assert.equal(run.seen.banner, ADS_PLAY);
        assert.equal(run.seen.adUiHidden, false);

        await run.refresh(MAIN_MEDIA_URL);
        run.small.playlist = CLEAN_PLAYLIST;
        await run.refresh(SMALL_MEDIA_URL);
        assert.equal(run.mirrorOn(), true);
        assert.equal(run.seen.banner, PBYP_MIRROR_TEXT);
    });

    test('a swap for the small player leaves the main one to leave its pre-roll as usual', async () => {
        const run = await preRoll();

        run.scope.twitch.backupHasAds = false;
        run.small.playlist = AD_PLAYLIST;
        await run.refresh(SMALL_MEDIA_URL);
        assert.equal(run.mirrorOn(), false);
        assert.equal(run.seen.banner, ADS_PLAY);
        assert.equal(run.seen.adUiHidden, false);

        assert.equal(await run.refresh(MAIN_MEDIA_URL), ALL_ADS.replace(/\n$/, ''));
        assert.equal(run.seen.banner, ADS_PLAY);

        mock.timers.tick(PROBE_MS);
        await run.refresh(MAIN_MEDIA_URL);
        assert.equal(run.seen.banner, 'Ad blocked (backup stream: site)');
        assert.equal(run.seen.adUiHidden, true);
        assert.equal(run.seen.prerollUiHidden, true);
    });

    test('a break ended by the stall watchdog', async () => {
        const run = await preRoll();

        run.scope.advance(STALL_TIMEOUT_MS);
        assert.equal(run.seen.reloads, 1);
        // The mirror goes for the reload, the ad goes on.
        assert.equal(run.mirrorOn(), false);
        assert.equal(run.seen.banner, ADS_PLAY);

        run.scope.advance(MAX_STALL_RELOADS * STALL_TIMEOUT_MS);
        assert.equal(run.seen.reloads, MAX_STALL_RELOADS);
        assert.equal(run.seen.banner, null);
        assert.equal(run.seen.adUiHidden, false);
    });
});
