import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { debugFlagSet, DEFAULT_CONFIG } from '../src/config.ts';
import {
    bannerText,
    createTwitchAdUiHider,
    hidesTwitchAdUi,
    hideTwitchDisplayAds,
    TWITCH_AD_UI_CSS,
    TWITCH_DISPLAY_AD_CSS,
} from '../src/page/banner.ts';
import { updateHeaders } from '../src/page/gql-headers.ts';
import { PBYP_HIDDEN_CSS, pbypMirrorAction } from '../src/page/pbyp-mirror.ts';
import { buildWorkerSource, isTwitchWorkerUrl } from '../src/page/worker-hook.ts';
import type { GqlHeaders } from '../src/messages.ts';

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
