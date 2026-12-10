import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { reloadPlayer } from '../src/page/player.ts';

function fakeTwitchPage({ paused = false, legacyRoot = false } = {}) {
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
    const doc = { querySelector: (selector: string) => (selector === '#root' ? root : null) } as unknown as Document;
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
        assert.equal(reloadPlayer(doc, noLog), false);
        assert.deepEqual(calls, []);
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
