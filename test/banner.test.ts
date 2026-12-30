import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createBanner } from '../src/page/banner.ts';

interface FakeElement {
    textContent: string;
    style: { cssText: string };
    readonly isConnected: boolean;
    remove(): void;
}

/** A page whose player, when it has one, holds the notice. */
function page() {
    const children: FakeElement[] = [];
    const selectors: string[] = [];
    let created = 0;
    const host = { appendChild: (el: FakeElement) => children.push(el) };
    const state = { hasPlayer: true };
    const doc = {
        querySelector: (selector: string) => {
            selectors.push(selector);
            return state.hasPlayer ? host : null;
        },
        createElement: (tag: string) => {
            assert.equal(tag, 'div');
            created++;
            const el: FakeElement = {
                textContent: '',
                style: { cssText: '' },
                get isConnected() {
                    return children.includes(el);
                },
                remove() {
                    const i = children.indexOf(el);
                    if (i >= 0) children.splice(i, 1);
                },
            };
            return el;
        },
    } as unknown as Document;
    return {
        show: createBanner(doc),
        children,
        selectors,
        state,
        texts: () => children.map((el) => el.textContent),
        created: () => created,
    };
}

describe('createBanner', () => {
    test('puts one notice on the player, which lets clicks through', () => {
        const { show, children, selectors, texts } = page();
        show('Ad detected');
        assert.deepEqual(texts(), ['Ad detected']);
        assert.deepEqual(selectors, ['.video-player__container, .video-player']);
        assert.match(children[0]!.style.cssText, /position:absolute/);
        assert.match(children[0]!.style.cssText, /pointer-events:none/);
    });

    test('changes the text of the notice it has', () => {
        const { show, texts, created } = page();
        show('first');
        show('second');
        assert.deepEqual(texts(), ['second']);
        assert.equal(created(), 1);
    });

    test('removes the notice on null, and makes a new one for the next text', () => {
        const { show, texts, created } = page();
        show('first');
        show(null);
        assert.deepEqual(texts(), []);
        show(null);
        show('second');
        assert.deepEqual(texts(), ['second']);
        assert.equal(created(), 2);
    });

    test('shows nothing while the page has no player, and the next text once it has one', () => {
        const { show, state, texts, created } = page();
        state.hasPlayer = false;
        assert.doesNotThrow(() => show('lost'));
        assert.doesNotThrow(() => show(null));
        assert.equal(created(), 0);
        state.hasPlayer = true;
        assert.deepEqual(texts(), []);
        show('seen');
        assert.deepEqual(texts(), ['seen']);
    });

    test('puts a notice back on the next text after the player removed it', () => {
        const { show, children, texts, created } = page();
        show('first');
        children.length = 0;
        show('second');
        assert.deepEqual(texts(), ['second']);
        assert.equal(created(), 2);
    });
});
