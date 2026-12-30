import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    AD_UI_CHECK_MS,
    handleReloadRequest,
    reloadIfAdUiUp,
    reloadPlayer,
    shouldRecoverStall,
    createInputLog,
    listenForInputs,
    namesOtherChannel,
    playsChannel,
    USER_INPUT_KEPT_MS,
    type ReloadPage,
} from '../src/page/player.ts';

function fakeTwitchPage({ paused = false, legacyRoot = false, adLabel = false } = {}) {
    const calls: string[] = [];
    const mediaPlayer = {
        playerInstance: {
            isPaused: () => paused,
            core: { paused },
            play: () => calls.push('play'),
        },
    };
    const playerComponent = { setPlayerActive() {}, props: { mediaPlayerInstance: mediaPlayer } };
    const stateComponent = {
        setInitialPlaybackSettings() {},
        setSrc: (options: unknown) => calls.push(`setSrc ${JSON.stringify(options)}`),
    };
    // root -> app -> [layout -> player, state]
    const tree = {
        stateNode: null,
        child: {
            stateNode: {},
            child: {
                stateNode: {},
                child: { stateNode: playerComponent },
                sibling: { stateNode: stateComponent },
            },
        },
    };
    const root: Record<string, unknown> = legacyRoot
        ? { _reactRootContainer: { _internalRoot: { current: tree } } }
        : { __reactContainer$abc: tree };
    const doc = {
        querySelector: (selector: string) =>
            selector === '#root' ? root : adLabel && selector === '[data-a-target="video-ad-label"]' ? {} : null,
    } as unknown as Document;
    return { doc, calls };
}

const noLog = () => {};

describe('reloadPlayer', () => {
    for (const legacyRoot of [false, true]) {
        test(`reloads with a fresh token and resumes playback (${legacyRoot ? 'legacy' : 'concurrent'} root)`, () => {
            const { doc, calls } = fakeTwitchPage({ legacyRoot });
            assert.equal(reloadPlayer(doc, noLog), true);
            assert.deepEqual(calls, ['setSrc {"isNewMediaPlayerInstance":true,"refreshAccessToken":true}', 'play']);
        });
    }

    test('leaves a paused player alone', () => {
        const { doc, calls } = fakeTwitchPage({ paused: true });
        const lines: unknown[][] = [];
        assert.equal(
            reloadPlayer(doc, (...args: unknown[]) => lines.push(args)),
            false,
        );
        assert.deepEqual(calls, []);
        assert.deepEqual(lines, [['reload skipped: player paused']]);
    });

    test('reloads a paused player when forced (a stuck player reports itself paused)', () => {
        const { doc, calls } = fakeTwitchPage({ paused: true });
        assert.equal(reloadPlayer(doc, noLog, { force: true }), true);
        assert.equal(calls.length, 2);
    });

    test('does nothing without a React root or a player', () => {
        const empty = { querySelector: () => null } as unknown as Document;
        assert.equal(reloadPlayer(empty, noLog), false);
        const noPlayer = { querySelector: () => ({ __reactContainer$x: { stateNode: null } }) } as unknown as Document;
        assert.equal(reloadPlayer(noPlayer, noLog), false);
    });

    test('never throws into the page', () => {
        const broken = {
            querySelector: () => {
                throw new Error('boom');
            },
        } as unknown as Document;
        assert.equal(reloadPlayer(broken, noLog), false);
    });
});

describe('reloadIfAdUiUp', () => {
    test("reloads the player while Twitch's ad label is still in the page", () => {
        const { doc, calls } = fakeTwitchPage({ adLabel: true });
        assert.equal(reloadIfAdUiUp(doc, noLog), true);
        assert.equal(calls.length, 2);
    });

    test("leaves the player alone once Twitch's ad label is gone", () => {
        const { doc, calls } = fakeTwitchPage();
        assert.equal(reloadIfAdUiUp(doc, noLog), false);
        assert.deepEqual(calls, []);
    });
});

describe('shouldRecoverStall', () => {
    const stalled = 100_000;
    const page = 'https://www.twitch.tv/SomeChannel';

    test('recovers the channel the page plays when the user did nothing', () => {
        assert.equal(shouldRecoverStall('somechannel', stalled, page, [], false), true);
        assert.equal(
            shouldRecoverStall('somechannel', stalled, 'https://player.twitch.tv/?channel=somechannel', [0], false),
            true,
        );
        // The user clicking around later, on the stuck player, does not count as a pause.
        assert.equal(shouldRecoverStall('somechannel', stalled, page, [stalled + 10_000], false), true);
    });

    test('leaves alone a player the user paused, or another channel', () => {
        assert.equal(shouldRecoverStall('somechannel', stalled, page, [stalled + 1500], false), false);
        assert.equal(shouldRecoverStall('somechannel', stalled, page, [stalled - 500], false), false);
        assert.equal(shouldRecoverStall('somechannel', stalled, 'https://www.twitch.tv/other', [0], false), false);
    });

    test('leaves alone a player the user paused before other inputs', () => {
        const inputs = [stalled - 20_000, stalled + 500, stalled + 5000, stalled + 7000];
        assert.equal(shouldRecoverStall('somechannel', stalled, page, inputs, false), false);
    });

    test('leaves alone a player in a background tab', () => {
        // Hidden, the player stops by itself: a fresh one would stop again after one playlist, in a loop.
        assert.equal(shouldRecoverStall('somechannel', stalled, page, [], true), false);
    });
});

describe('createInputLog', () => {
    const typed = (target: unknown) => ({ type: 'keydown', target }) as unknown as Event;

    test('keeps the inputs of the last USER_INPUT_KEPT_MS', () => {
        let now = 1000;
        const inputs = createInputLog(() => now);
        inputs.record({ type: 'pointerdown', target: null } as unknown as Event);
        now += USER_INPUT_KEPT_MS;
        inputs.record(typed(null));
        assert.deepEqual(inputs.times(), [1000, now]);
        now += 1;
        inputs.record(typed({ tagName: 'DIV' }));
        assert.deepEqual(inputs.times(), [now - 1, now]);
    });

    test('leaves out the keys typed in a text field: they do not pause the player', () => {
        const inputs = createInputLog(() => 1000);
        inputs.record(typed({ tagName: 'TEXTAREA' }));
        inputs.record(typed({ tagName: 'INPUT', type: 'text' }));
        inputs.record(typed({ tagName: 'DIV', isContentEditable: true }));
        assert.deepEqual(inputs.times(), []);
        // The volume slider of the player is no text field, nor is a click on one a key.
        inputs.record(typed({ tagName: 'INPUT', type: 'range' }));
        inputs.record({ type: 'pointerdown', target: { tagName: 'TEXTAREA' } } as unknown as Event);
        assert.deepEqual(inputs.times(), [1000, 1000]);
    });
});

describe('listenForInputs', () => {
    /** A page with the input log listening on it, and a video that fires its `pause`. */
    function listen() {
        const listeners = new Map<string, (event: Event) => void>();
        const doc = {
            addEventListener(type: string, listener: (event: Event) => void, options: AddEventListenerOptions) {
                // Media events do not bubble: only a capture listener on the document gets them.
                assert.equal(options.capture, true);
                listeners.set(type, listener);
            },
        } as unknown as Document;
        const inputs = createInputLog(() => 100_000);
        listenForInputs(doc, inputs);
        const pause = ({ main = true, readyState = 4, ended = false } = {}) => {
            const target = {
                tagName: 'VIDEO',
                matches: (selector: string) => main && selector === '.video-player__container video',
                readyState,
                ended,
            };
            listeners.get('pause')?.({ type: 'pause', target } as unknown as Event);
        };
        const recovers = () =>
            shouldRecoverStall('somechannel', 100_000, 'https://www.twitch.tv/somechannel', inputs.times(), false);
        return { listeners, pause, recovers };
    }

    test('listens to the pointer, the keys and the pauses', () => {
        assert.deepEqual([...listen().listeners.keys()], ['pointerdown', 'keydown', 'pause']);
    });

    test('a pause with no page input (media key, picture-in-picture window) is left alone', () => {
        const { pause, recovers } = listen();
        pause();
        assert.equal(recovers(), false);
    });

    test('a player that ran out of data or ended reports itself paused too: it is still recovered', () => {
        const { pause, recovers } = listen();
        pause({ readyState: 2 });
        pause({ readyState: 0 });
        pause({ ended: true });
        assert.equal(recovers(), true);
    });

    test('the pause of another video (an ad, the small player) says nothing about the player', () => {
        const { pause, recovers } = listen();
        pause({ main: false });
        assert.equal(recovers(), true);
    });
});

describe('the channel of an address', () => {
    const dashboard = [
        'https://dashboard.twitch.tv/u/SomeChannel/stream-manager',
        'https://dashboard.twitch.tv/popout/u/somechannel/stream-manager/activity-feed',
    ];

    test('a dashboard page names the channel after "u"', () => {
        for (const href of dashboard) {
            assert.equal(namesOtherChannel('somechannel', href), false, href);
            assert.equal(namesOtherChannel('other', href), true, href);
            assert.equal(playsChannel('somechannel', href), true, href);
            assert.equal(playsChannel('other', href), false, href);
        }
    });

    test('the other segments of a path name no channel', () => {
        assert.equal(playsChannel('u', dashboard[0]!), false);
        assert.equal(playsChannel('stream-manager', dashboard[0]!), false);
        assert.equal(playsChannel('chat', 'https://www.twitch.tv/popout/somechannel/chat'), false);
        assert.equal(playsChannel('somechannel', 'https://www.twitch.tv/moderator/somechannel'), true);
        assert.equal(playsChannel('somechannel', 'https://www.twitch.tv/somechannel/videos'), true);
    });
});

describe('handleReloadRequest', () => {
    function page(href: string, adLabel = false) {
        const { doc, calls } = fakeTwitchPage({ adLabel });
        const timers: { run: () => void; ms: number }[] = [];
        let breaks = 0;
        const reloadPage: ReloadPage = {
            doc,
            log: noLog,
            href: () => href,
            hidden: () => false,
            userInputs: () => [],
            adBreaks: () => breaks,
            later: (run, ms) => timers.push({ run, ms }),
        };
        return {
            reloadPage,
            calls,
            timers,
            setHref: (next: string) => (href = next),
            nextBreak: () => breaks++,
        };
    }
    const reloads = (calls: string[]) => calls.filter((call) => call.startsWith('setSrc')).length;

    test("reloads the player of the request's channel", () => {
        const { reloadPage, calls } = page('https://www.twitch.tv/somechannel');
        handleReloadRequest({ __adswap: 'reload-player', channel: 'somechannel' }, reloadPage);
        assert.equal(reloads(calls), 1);
    });

    test('leaves the player alone when the request is for another channel', () => {
        const { reloadPage, calls, timers } = page('https://www.twitch.tv/other', true);
        handleReloadRequest({ __adswap: 'reload-player', channel: 'somechannel' }, reloadPage);
        handleReloadRequest({ __adswap: 'reload-player', channel: 'somechannel', ifAdUi: true }, reloadPage);
        for (const timer of timers) timer.run();
        assert.equal(reloads(calls), 0);
    });

    test('checks the ad UI later, unless the user moved to another channel or a new break started', () => {
        const { reloadPage, calls, timers, setHref, nextBreak } = page('https://www.twitch.tv/somechannel', true);
        const request = { __adswap: 'reload-player', channel: 'somechannel', ifAdUi: true } as const;
        handleReloadRequest(request, reloadPage);
        assert.deepEqual(
            timers.map((timer) => timer.ms),
            [AD_UI_CHECK_MS],
        );
        timers[0]!.run();
        assert.equal(reloads(calls), 1);

        handleReloadRequest(request, reloadPage);
        setHref('https://www.twitch.tv/other');
        timers[1]!.run();
        handleReloadRequest(request, reloadPage);
        setHref('https://www.twitch.tv/somechannel');
        nextBreak();
        timers[2]!.run();
        assert.equal(reloads(calls), 1);
    });

    test('reloads on pages that name no channel: front page carousel, team page, mini-player of other pages', () => {
        for (const href of [
            'https://www.twitch.tv/',
            'https://www.twitch.tv/directory/category/just-chatting',
            'https://www.twitch.tv/following',
            'https://www.twitch.tv/team/someteam',
            'https://www.twitch.tv/popout/SomeChannel/chat',
            'https://player.twitch.tv/?channel=SomeChannel',
        ]) {
            const { reloadPage, calls } = page(href);
            handleReloadRequest({ __adswap: 'reload-player', channel: 'somechannel' }, reloadPage);
            assert.equal(reloads(calls), 1, href);
        }
    });

    test('a stalled player is reloaded, even paused, only on its channel', () => {
        const stalled = { __adswap: 'reload-player', channel: 'somechannel', stalledSince: 1000 } as const;
        const own = page('https://www.twitch.tv/somechannel');
        handleReloadRequest(stalled, own.reloadPage);
        assert.equal(reloads(own.calls), 1);
        const other = page('https://www.twitch.tv/other');
        handleReloadRequest(stalled, other.reloadPage);
        assert.equal(reloads(other.calls), 0);
    });
});
