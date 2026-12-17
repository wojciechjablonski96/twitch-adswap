import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { reloadIfAdUiUp, reloadPlayer, shouldRecoverStall } from '../src/page/player.ts';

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
        assert.equal(shouldRecoverStall('somechannel', stalled, page, Number.NEGATIVE_INFINITY, false), true);
        assert.equal(
            shouldRecoverStall('somechannel', stalled, 'https://player.twitch.tv/?channel=somechannel', 0, false),
            true,
        );
        // The user clicking around later, on the stuck player, does not count as a pause.
        assert.equal(shouldRecoverStall('somechannel', stalled, page, stalled + 10_000, false), true);
    });

    test('leaves alone a player the user paused, or another channel', () => {
        assert.equal(shouldRecoverStall('somechannel', stalled, page, stalled + 1500, false), false);
        assert.equal(shouldRecoverStall('somechannel', stalled, page, stalled - 500, false), false);
        assert.equal(shouldRecoverStall('somechannel', stalled, 'https://www.twitch.tv/other', 0, false), false);
    });

    test('leaves alone a player in a background tab', () => {
        // Hidden, the player stops by itself: a fresh one would stop again after one playlist, in a loop.
        assert.equal(shouldRecoverStall('somechannel', stalled, page, Number.NEGATIVE_INFINITY, true), false);
    });
});
