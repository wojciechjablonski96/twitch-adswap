import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import {
    CAPTURE_STORAGE_KEY,
    captureFlagSet,
    backupName,
    debugFlagSet,
    DEFAULT_CONFIG,
    PREROLL_SWAP_STORAGE_KEY,
    prerollSwapOn,
    storageFlagSet,
} from '../src/config.ts';
import {
    bannerText,
    createTwitchAdUiHider,
    hidesPrerollUi,
    hidesTwitchAdUi,
    hideTwitchDisplayAds,
    TWITCH_AD_UI_CSS,
    TWITCH_DISPLAY_AD_CSS,
    TWITCH_PREROLL_UI_CSS,
} from '../src/page/banner.ts';
import { updateHeaders } from '../src/page/gql-headers.ts';
import { PBYP_HIDDEN_CSS, pbypMirrorAction } from '../src/page/pbyp-mirror.ts';
import { hasAds } from '../src/worker/playlist.ts';
import { buildWorkerSource, isTwitchWorkerUrl } from '../src/page/worker-hook.ts';
import type { GqlHeaders } from '../src/messages.ts';
import { createLogger, guarded, reportError } from '../src/log.ts';

describe('isTwitchWorkerUrl', () => {
    test("recognizes blob URLs created by Twitch's pages", () => {
        assert.equal(isTwitchWorkerUrl('blob:https://www.twitch.tv/0b6f-uuid'), true);
        assert.equal(isTwitchWorkerUrl('blob:https://player.twitch.tv/0b6f-uuid'), true);
    });

    test('ignores everything else', () => {
        assert.equal(isTwitchWorkerUrl('https://www.twitch.tv/worker.js'), false);
        assert.equal(isTwitchWorkerUrl('blob:https://nottwitch.tv/uuid'), false);
        assert.equal(isTwitchWorkerUrl('blob:https://twitch.tv.evil.com/uuid'), false);
        assert.equal(isTwitchWorkerUrl('not a url'), false);
    });
});

test('buildWorkerSource puts the config first, then our code, then the original worker', () => {
    const source = buildWorkerSource(DEFAULT_CONFIG, 'OUR_CODE', 'ORIGINAL');
    assert.ok(source.startsWith('globalThis.__ADSWAP_CONFIG__ = {'));
    assert.ok(source.indexOf('OUR_CODE') < source.indexOf('ORIGINAL'));
});

test('updateHeaders keeps only the interesting headers and reports changes', () => {
    const target: GqlHeaders = {};
    const headers = new Headers({ 'client-integrity': 'a', 'X-Device-Id': 'b', Cookie: 'no' });
    assert.equal(updateHeaders(target, headers), true);
    assert.deepEqual(target, { 'Client-Integrity': 'a', 'X-Device-Id': 'b' });
    assert.equal(updateHeaders(target, headers), false);
});

test('bannerText describes every worker event', () => {
    assert.match(bannerText({ __adswap: 'ad-swapped', channel: 'c', playerType: 'embed' })!, /embed/);
    assert.ok(bannerText({ __adswap: 'ad-start', channel: 'c' }));
    assert.ok(bannerText({ __adswap: 'ad-stripped', channel: 'c' }));
    assert.equal(bannerText({ __adswap: 'ad-end', channel: 'c' }), null);
});

describe("Twitch's ad notice", () => {
    test('is hidden only while an ad-free stream plays in place of the ad', () => {
        assert.equal(hidesTwitchAdUi({ __adswap: 'ad-swapped', channel: 'c', playerType: 'embed' }), true);
        assert.equal(hidesTwitchAdUi({ __adswap: 'ad-start', channel: 'c' }), false);
        assert.equal(hidesTwitchAdUi({ __adswap: 'ad-stripped', channel: 'c' }), false);
        assert.equal(hidesTwitchAdUi({ __adswap: 'ad-end', channel: 'c' }), false);
        assert.equal(hidesTwitchAdUi({ __adswap: 'reload-player', channel: 'c' }), null);
    });

    test('the CSS hides its label and countdown', () => {
        assert.match(TWITCH_AD_UI_CSS, /video-ad-label/);
        assert.match(TWITCH_AD_UI_CSS, /video-ad-countdown/);
        // The ad's "Learn more" button, only next to the ad notice: the player has other buttons in its overlay.
        assert.ok(
            TWITCH_AD_UI_CSS.includes(
                '.video-player__overlay > :has([data-a-target="video-ad-label"]) ~ :has(> div:only-child > button:only-child)',
            ),
        );
        // The "Ad ⓘ" button, beside the notice in the same block.
        assert.ok(
            TWITCH_AD_UI_CSS.includes('div:has(> [data-a-target="video-ad-label"]) ~ div:has(> button:only-child)'),
        );
    });

    test('is hidden with one style element, removed to show it again', () => {
        const head: unknown[] = [];
        const doc = {
            head: { appendChild: (el: unknown) => head.push(el) },
            createElement: () => {
                const el = {
                    textContent: '',
                    get isConnected() {
                        return head.includes(el);
                    },
                    remove: () => head.splice(head.indexOf(el), 1),
                };
                return el;
            },
        } as unknown as Document;
        const hide = createTwitchAdUiHider(doc);
        hide(true);
        hide(true);
        assert.equal(head.length, 1);
        assert.equal((head[0] as { textContent: string }).textContent, TWITCH_AD_UI_CSS);
        hide(false);
        assert.equal(head.length, 0);
        hide(false);
        hide(true);
        assert.equal(head.length, 1);

        const hidePreroll = createTwitchAdUiHider(doc, TWITCH_PREROLL_UI_CSS);
        hidePreroll(true);
        assert.equal((head[1] as { textContent: string }).textContent, TWITCH_PREROLL_UI_CSS);
    });
});

describe("Twitch's ad UI left up by a pre-roll cut short", () => {
    test('is hidden from a pre-roll swap to the next break', () => {
        const swapped = { __adswap: 'ad-swapped', channel: 'c', playerType: 'embed' } as const;
        assert.equal(hidesPrerollUi({ ...swapped, preroll: true }), true);
        assert.equal(hidesPrerollUi(swapped), null);
        assert.equal(hidesPrerollUi({ __adswap: 'ad-end', channel: 'c' }), null);
        assert.equal(hidesPrerollUi({ __adswap: 'reload-player', channel: 'c' }), null);
        assert.equal(hidesPrerollUi({ __adswap: 'ad-start', channel: 'c' }), false);
    });

    test('the CSS hides its notice and the small player', () => {
        assert.ok(TWITCH_PREROLL_UI_CSS.startsWith(TWITCH_AD_UI_CSS));
        assert.match(TWITCH_PREROLL_UI_CSS, /\.picture-by-picture-player \{ display: none !important; \}/);
    });
});

test("Twitch's display ads (the Turbo band under the video) are hidden and the video regains the player, with one style element", () => {
    assert.match(TWITCH_DISPLAY_AD_CSS, /sda-wrapper/);
    assert.match(TWITCH_DISPLAY_AD_CSS, /video-player--stream-display-ad/);
    const head: { textContent: string }[] = [];
    const doc = {
        head: { appendChild: (el: { textContent: string }) => head.push(el) },
        createElement: () => ({ textContent: '' }),
    } as unknown as Document;
    hideTwitchDisplayAds(doc);
    assert.deepEqual(head, [{ textContent: TWITCH_DISPLAY_AD_CSS }]);
});

describe('the live of the picture-by-picture player, mirrored over an ad left in whole', () => {
    test('starts when the ad is shown, stops on an ad-free stream or a reload, ends with the break', () => {
        assert.equal(pbypMirrorAction({ __adswap: 'ad-shown', channel: 'c' }), 'start');
        assert.equal(pbypMirrorAction({ __adswap: 'ad-start', channel: 'c' }), 'stop');
        assert.equal(pbypMirrorAction({ __adswap: 'ad-swapped', channel: 'c', playerType: 'embed' }), 'stop');
        assert.equal(pbypMirrorAction({ __adswap: 'ad-stripped', channel: 'c' }), 'stop');
        assert.equal(pbypMirrorAction({ __adswap: 'reload-player', channel: 'c' }), 'stop');
        assert.equal(pbypMirrorAction({ __adswap: 'ad-end', channel: 'c' }), 'end');
    });

    test('hides the small player without stopping its video', () => {
        assert.match(PBYP_HIDDEN_CSS, /picture-by-picture-player/);
        assert.match(PBYP_HIDDEN_CSS, /opacity: 0/);
        assert.match(PBYP_HIDDEN_CSS, /position: absolute/);
        assert.doesNotMatch(PBYP_HIDDEN_CSS, /display|visibility/);
    });
});

describe('storageFlagSet', () => {
    test("is on only when the key is '1'", () => {
        const storage = { getItem: (key: string) => (key === PREROLL_SWAP_STORAGE_KEY ? '1' : null) };
        assert.equal(
            storageFlagSet(() => storage, PREROLL_SWAP_STORAGE_KEY),
            true,
        );
        assert.equal(
            storageFlagSet(() => storage, 'other'),
            false,
        );
    });
});

describe('DEFAULT_CONFIG', () => {
    test('tries the site player first, signed out, and each backup name only once', () => {
        const names = DEFAULT_CONFIG.backupPlayers.map(backupName);
        assert.equal(names[0], 'site');
        assert.equal(new Set(names).size, names.length);
    });

    test("takes only Twitch's own ad tags as ad markers", () => {
        assert.deepEqual(DEFAULT_CONFIG.adMarkers, ['stitched', 'twitch-stitched-ad', 'X-TV-TWITCH-AD']);
        assert.equal(hasAds('#EXT-X-CUE-OUT:DURATION=30\n', DEFAULT_CONFIG.adMarkers), false);
    });
});

describe('prerollSwapOn', () => {
    test("is on by default, and off only when the key is '0'", () => {
        assert.equal(DEFAULT_CONFIG.prerollSwap, true);
        const storage = (value: string | null) => () => ({
            getItem: (key: string) => (key === PREROLL_SWAP_STORAGE_KEY ? value : null),
        });
        assert.equal(prerollSwapOn(storage(null)), true);
        assert.equal(prerollSwapOn(storage('1')), true);
        assert.equal(prerollSwapOn(storage('0')), false);
    });

    test('stays on when the storage cannot be read', () => {
        assert.equal(
            prerollSwapOn(() => {
                throw new Error('blocked');
            }),
            true,
        );
    });
});

describe('debugFlagSet', () => {
    const storage = (value: string | null) => () => ({ getItem: () => value });

    test("is on only when localStorage.adswapDebug is '1'", () => {
        assert.equal(debugFlagSet(storage('1')), true);
        assert.equal(debugFlagSet(storage('0')), false);
        assert.equal(debugFlagSet(storage(null)), false);
    });

    test('is off when the storage cannot be read', () => {
        assert.equal(
            debugFlagSet(() => {
                throw new Error('SecurityError');
            }),
            false,
        );
    });
});

describe('captureFlagSet', () => {
    test("is off by default, and on only when localStorage.adswapCapture is '1'", () => {
        assert.equal(DEFAULT_CONFIG.capture, false);
        const storage = (value: string | null) => () => ({
            getItem: (key: string) => (key === CAPTURE_STORAGE_KEY ? value : null),
        });
        assert.equal(captureFlagSet(storage('1')), true);
        assert.equal(captureFlagSet(storage('0')), false);
        assert.equal(captureFlagSet(storage(null)), false);
    });
});

describe('guarded', () => {
    test('returns what the step returns', () => {
        const lines: unknown[][] = [];
        assert.equal(
            guarded(
                (...args) => lines.push(args),
                'banner',
                () => 1,
                0,
            ),
            1,
        );
        assert.deepEqual(lines, []);
    });

    test('logs a step that throws and returns the fallback', () => {
        const lines: unknown[][] = [];
        const error = new Error('no body');
        const result = guarded(
            (...args) => lines.push(args),
            'banner',
            () => {
                throw error;
            },
            'fallback',
        );
        assert.equal(result, 'fallback');
        assert.deepEqual(lines, [['banner setup failed:', error]]);
    });

    test('shows a step that throws in the console, with debug logs off', (t) => {
        const warn = t.mock.method(console, 'warn', () => {});
        guarded(
            createLogger('[AdSwap]', false),
            'banner',
            () => {
                throw new Error('no body');
            },
            null,
        );
        assert.equal(warn.mock.callCount(), 1);
    });
});

describe('reportError', () => {
    /** What reached the console, without the time. */
    function warnings(t: TestContext) {
        const warn = t.mock.method(console, 'warn', () => {});
        return () => warn.mock.calls.map(({ arguments: [prefix, , ...rest] }) => [prefix, ...rest]);
    }

    test('warns once for each kind of error with debug logs off', (t) => {
        const shown = warnings(t);
        const log = createLogger('[AdSwap]', false);
        const first = new Error('first');
        reportError(log, 'reload failed:', first);
        reportError(log, 'reload failed:', new Error('second'));
        reportError(log, 'could not check a video:', 'x');
        assert.deepEqual(shown(), [
            ['[AdSwap]', 'reload failed:', first],
            ['[AdSwap]', 'could not check a video:', 'x'],
        ]);
    });

    test('logs every one of them', (t) => {
        warnings(t);
        const lines: unknown[][] = [];
        const log = (...args: unknown[]) => void lines.push(args);
        reportError(log, 'reload failed:', 1);
        reportError(log, 'reload failed:', 2);
        assert.deepEqual(lines, [
            ['reload failed:', 1],
            ['reload failed:', 2],
        ]);
    });
});
