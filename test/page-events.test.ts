import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { WorkerEvent } from '../src/messages.ts';
import { bannerText } from '../src/page/banner.ts';
import { createPageEvents } from '../src/page/events.ts';
import { PBYP_MIRROR_TEXT } from '../src/page/pbyp-mirror.ts';
import { namesOtherChannel } from '../src/page/player.ts';

const SWAPPED = { __adswap: 'ad-swapped', playerType: 'embed' } as const;

/** The page at `address`, with what its banner, hiders, mirror and reloads were last told. */
function page(address: string) {
    const seen = {
        banner: null as string | null,
        adUiHidden: false,
        prerollUiHidden: false,
        mirrored: [] as string[],
        reloads: [] as string[],
        breaks: [] as string[],
    };
    let href = address;
    const events = createPageEvents({
        log: () => {},
        showsChannel: (channel) => !namesOtherChannel(channel, href),
        mirror: (event) => {
            const state = event.__adswap === 'ad-free-player' ? ` ${event.available}` : '';
            seen.mirrored.push(`${event.__adswap} ${event.channel}${state}`);
        },
        reload: (event) => seen.reloads.push(event.channel),
        showBanner: (text) => (seen.banner = text),
        hideTwitchAdUi: (hide) => (seen.adUiHidden = hide),
        hidePrerollUi: (hide) => (seen.prerollUiHidden = hide),
        onBreak: (channel, started) => seen.breaks.push(`${channel} ${started ? 'starts' : 'ends'}`),
    });
    return { seen, ...events, moveTo: (next: string) => (href = next) };
}

describe('the events of the shown channel', () => {
    test('drive the banner, the ad UI, the mirror and the count of breaks', () => {
        const { seen, onEvent, adBreaks } = page('https://www.twitch.tv/shown');
        const start: WorkerEvent = { __adswap: 'ad-start', channel: 'shown' };
        onEvent(start);
        assert.equal(seen.banner, bannerText(start));
        assert.equal(adBreaks(), 1);
        onEvent({ ...SWAPPED, channel: 'shown', preroll: true });
        assert.ok(seen.adUiHidden && seen.prerollUiHidden);
        onEvent({ __adswap: 'ad-free-player', channel: 'shown', available: true });
        onEvent({ __adswap: 'ad-end', channel: 'shown' });
        assert.equal(seen.banner, null);
        assert.equal(seen.adUiHidden, false);
        // Twitch may keep its pre-roll UI up after the break.
        assert.equal(seen.prerollUiHidden, true);
        assert.deepEqual(seen.breaks, ['shown starts', 'shown ends']);
        assert.deepEqual(seen.mirrored, [
            'ad-start shown',
            'ad-swapped shown',
            'ad-free-player shown true',
            'ad-end shown',
        ]);
    });

    test('a late one, from another player after the end of the break, is not counted as a new break', () => {
        const { onEvent, adBreaks } = page('https://www.twitch.tv/shown');
        onEvent({ __adswap: 'ad-start', channel: 'shown' });
        onEvent({ __adswap: 'ad-end', channel: 'shown' });
        onEvent({ __adswap: 'ad-stripped', channel: 'shown' });
        assert.equal(adBreaks(), 1);
    });

    test('are taken on a page that names no channel', () => {
        const { seen, onEvent } = page('https://www.twitch.tv/');
        onEvent({ ...SWAPPED, channel: 'any' });
        assert.equal(seen.adUiHidden, true);
    });
});

describe('the events of another channel', () => {
    test('its ad does not stop the mirror of the shown channel, nor change its banner', () => {
        const { seen, onEvent } = page('https://www.twitch.tv/shown');
        const shown: WorkerEvent = { __adswap: 'ad-shown', channel: 'shown' };
        onEvent({ __adswap: 'ad-start', channel: 'shown' });
        onEvent(shown);
        onEvent({ __adswap: 'ad-start', channel: 'other' });
        onEvent({ ...SWAPPED, channel: 'other', preroll: true });
        onEvent({ __adswap: 'ad-free-player', channel: 'other', available: false });
        assert.equal(seen.banner, bannerText(shown));
        assert.equal(seen.adUiHidden, false);
        assert.equal(seen.prerollUiHidden, false);
        assert.deepEqual(seen.mirrored, ['ad-start shown', 'ad-shown shown']);
    });

    test('the end of its break leaves the banner and the ad UI of the shown channel', () => {
        const { seen, onEvent } = page('https://www.twitch.tv/shown');
        const swapped: WorkerEvent = { ...SWAPPED, channel: 'shown' };
        onEvent({ __adswap: 'ad-start', channel: 'other' });
        onEvent({ __adswap: 'ad-start', channel: 'shown' });
        onEvent(swapped);
        onEvent({ __adswap: 'ad-end', channel: 'other' });
        assert.equal(seen.banner, bannerText(swapped));
        assert.equal(seen.adUiHidden, true);
        assert.ok(!seen.mirrored.includes('ad-end other'));
    });

    test('its break is not counted: a pending check of the ad UI of the shown channel goes on', () => {
        const { onEvent, adBreaks } = page('https://www.twitch.tv/shown');
        onEvent({ __adswap: 'ad-start', channel: 'other' });
        assert.equal(adBreaks(), 0);
    });

    test('its reload request does not stop the mirror, and is still handed on: the reload checks the channel', () => {
        const { seen, onEvent } = page('https://www.twitch.tv/shown');
        onEvent({ __adswap: 'reload-player', channel: 'other' });
        assert.deepEqual(seen.mirrored, []);
        assert.deepEqual(seen.reloads, ['other']);
    });
});

describe('when the user moves to another channel during a break', () => {
    test('the end of the old break takes the banner down', () => {
        const { seen, onEvent, moveTo } = page('https://www.twitch.tv/old');
        onEvent({ __adswap: 'ad-start', channel: 'old' });
        onEvent({ ...SWAPPED, channel: 'old' });
        moveTo('https://www.twitch.tv/new');
        onEvent({ __adswap: 'ad-end', channel: 'old' });
        assert.equal(seen.banner, null);
        assert.equal(seen.adUiHidden, false);
    });

    test('the old break ending late leaves the banner of the new one', () => {
        const { seen, onEvent, moveTo } = page('https://www.twitch.tv/old');
        onEvent({ __adswap: 'ad-start', channel: 'old' });
        moveTo('https://www.twitch.tv/new');
        const swapped: WorkerEvent = { ...SWAPPED, channel: 'new' };
        onEvent({ __adswap: 'ad-start', channel: 'new' });
        onEvent(swapped);
        onEvent({ __adswap: 'ad-end', channel: 'old' });
        assert.equal(seen.banner, bannerText(swapped));
        assert.equal(seen.adUiHidden, true);
    });

    test('an old break that never ends does not keep the banner of the new one up', () => {
        const { seen, onEvent, moveTo } = page('https://www.twitch.tv/old');
        onEvent({ __adswap: 'ad-start', channel: 'old' });
        moveTo('https://www.twitch.tv/new');
        onEvent({ __adswap: 'ad-start', channel: 'new' });
        onEvent({ __adswap: 'ad-end', channel: 'new' });
        assert.equal(seen.banner, null);
    });

    test('a break that started before the address changed is taken from its next event on', () => {
        const { seen, onEvent, moveTo } = page('https://www.twitch.tv/old');
        onEvent({ __adswap: 'ad-start', channel: 'new' });
        assert.equal(seen.banner, null);
        moveTo('https://www.twitch.tv/new');
        onEvent({ ...SWAPPED, channel: 'new' });
        assert.equal(seen.adUiHidden, true);
        onEvent({ __adswap: 'ad-end', channel: 'new' });
        assert.equal(seen.adUiHidden, false);
    });
});

describe('the notices about the small picture-by-picture player', () => {
    test('reach neither the banner, the ad UI nor the mirror', () => {
        const { seen, onEvent } = page('https://www.twitch.tv/shown');
        const shown: WorkerEvent = { __adswap: 'ad-shown', channel: 'shown' };
        onEvent({ __adswap: 'ad-start', channel: 'shown' });
        onEvent(shown);
        onEvent({ ...SWAPPED, channel: 'shown', preroll: true, small: true });
        onEvent({ __adswap: 'ad-stripped', channel: 'shown', small: true });
        onEvent({ __adswap: 'ad-shown', channel: 'shown', small: true });
        assert.equal(seen.banner, bannerText(shown));
        assert.equal(seen.adUiHidden, false);
        assert.equal(seen.prerollUiHidden, false);
        assert.deepEqual(seen.mirrored, ['ad-start shown', 'ad-shown shown']);
    });

    test('its start of a break is counted and followed, with no banner', () => {
        const { seen, onEvent, adBreaks } = page('https://www.twitch.tv/shown');
        onEvent({ __adswap: 'ad-start', channel: 'shown', small: true });
        assert.equal(seen.banner, null);
        assert.equal(adBreaks(), 1);
        assert.deepEqual(seen.mirrored, ['ad-start shown']);
        onEvent({ __adswap: 'ad-end', channel: 'shown' });
        assert.deepEqual(seen.breaks, ['shown starts', 'shown ends']);
    });
});

describe('the banner when the mirror stops', () => {
    test('goes back to the text of the last break event, until the break ends', () => {
        const { seen, onEvent, onMirror } = page('https://www.twitch.tv/shown');
        const shown: WorkerEvent = { __adswap: 'ad-shown', channel: 'shown' };
        onEvent({ __adswap: 'ad-start', channel: 'shown' });
        onEvent(shown);
        onMirror(true);
        assert.equal(seen.banner, PBYP_MIRROR_TEXT);
        onMirror(false);
        assert.equal(seen.banner, bannerText(shown));
        onMirror(true);
        onEvent({ __adswap: 'ad-end', channel: 'shown' });
        onMirror(false);
        assert.equal(seen.banner, null);
    });
});

describe('a break followed without its start', () => {
    /** The page on channel `old`, and what its mirror is told about the small player. */
    function joined(before: WorkerEvent[]) {
        const run = page('https://www.twitch.tv/old');
        for (const event of before) run.onEvent(event);
        run.moveTo('https://www.twitch.tv/new');
        run.seen.mirrored.length = 0;
        run.onEvent({ __adswap: 'ad-shown', channel: 'new' });
        return run.seen.mirrored;
    }
    const start: WorkerEvent = { __adswap: 'ad-start', channel: 'new' };
    const free: WorkerEvent = { __adswap: 'ad-free-player', channel: 'new', available: true };

    test('gives the mirror the last state of the small player, sent while the page did not show the channel', () => {
        assert.deepEqual(joined([start, free]), ['ad-free-player new true', 'ad-shown new']);
    });

    test('tells the mirror the small player is not ad-free if none was reported in this break', () => {
        assert.deepEqual(joined([start, free, { __adswap: 'ad-end', channel: 'new' }]), [
            'ad-free-player new false',
            'ad-shown new',
        ]);
        assert.deepEqual(joined([free, start]), ['ad-free-player new false', 'ad-shown new']);
    });
});
