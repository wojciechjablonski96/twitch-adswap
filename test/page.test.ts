import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { debugFlagSet, DEFAULT_CONFIG } from '../src/config.ts';
import { bannerText } from '../src/page/banner.ts';
import { updateHeaders } from '../src/page/gql-headers.ts';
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
