import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import {
    createPbypMirror,
    MAIN_VIDEO_SELECTOR,
    PBYP_HIDDEN_CSS,
    PBYP_VIDEO_SELECTOR,
} from '../src/page/pbyp-mirror.ts';
import type { WorkerEvent } from '../src/messages.ts';

class FakeVideo {
    paused = false;
    videoWidth = 640;
    readyState = 4;
    muted = false;
    volume = 0.5;
    autoplay = false;
    playsInline = false;
    srcObject: unknown = null;
    style = { cssText: '' };
    isConnected = true;
    stopped = 0;
    captureError: Error | null = null;
    readonly next: FakeVideo[] = [];
    private readonly listeners: (() => void)[] = [];

    addEventListener(_: string, listener: () => void): void {
        this.listeners.push(listener);
    }
    removeEventListener(_: string, listener: () => void): void {
        this.listeners.splice(this.listeners.indexOf(listener), 1);
    }
    /** Twitch's controls change the volume or mute. */
    set(volume: number, muted: boolean): void {
        this.volume = volume;
        this.muted = muted;
        for (const listener of [...this.listeners]) listener();
    }
    get listenerCount(): number {
        return this.listeners.length;
    }
    after(el: FakeVideo): void {
        el.isConnected = true;
        this.next.push(el);
    }
    remove(): void {
        this.isConnected = false;
    }
    play(): Promise<void> {
        return Promise.resolve();
    }
    captureStream(): { getTracks(): { stop(): void }[] } {
        if (this.captureError) throw this.captureError;
        const track = { stop: () => this.stopped++ };
        return { getTracks: () => [track, track] };
    }
}

class FakePage {
    main = new FakeVideo();
    small: FakeVideo | null = new FakeVideo();
    readonly head: { textContent: string; remove(): void }[] = [];
    readonly logs: string[] = [];
    readonly mirrored: boolean[] = [];
    readonly docListeners = new Map<string, Set<() => void>>();

    readonly doc = {
        addEventListener: (type: string, listener: () => void) => {
            if (!this.docListeners.has(type)) this.docListeners.set(type, new Set());
            this.docListeners.get(type)!.add(listener);
        },
        removeEventListener: (type: string, listener: () => void) => this.docListeners.get(type)?.delete(listener),
        head: { appendChild: (el: { textContent: string; remove(): void }) => this.head.push(el) },
        querySelector: (selector: string) => {
            if (selector === PBYP_VIDEO_SELECTOR) return this.small;
            if (selector === MAIN_VIDEO_SELECTOR) return this.main;
            return null;
        },
        createElement: (tag: string) => {
            if (tag === 'video') {
                const video = new FakeVideo();
                video.isConnected = false;
                return video;
            }
            const style = {
                textContent: '',
                remove: () => {
                    const i = this.head.indexOf(style);
                    if (i >= 0) this.head.splice(i, 1);
                },
            };
            return style;
        },
    } as unknown as Document;

    readonly onEvent = createPbypMirror(
        this.doc,
        (...args: unknown[]) => this.logs.push(args.map(String).join(' ')),
        (on) => this.mirrored.push(on),
    );

    constructor() {
        // The small player's playlist is ad-free, unless a test says otherwise.
        this.onEvent(adFree(true));
    }

    /** The user clicks somewhere on the page. */
    click(): void {
        for (const listener of [...(this.docListeners.get('pointerdown') ?? [])]) listener();
    }

    get gestureListeners(): number {
        return [...this.docListeners.values()].reduce((n, set) => n + set.size, 0);
    }

    get overlay(): FakeVideo | undefined {
        return this.main.next.at(-1);
    }
}

class FakeAudioContext {
    static state: AudioContextState = 'running';
    static fail = false;
    static readonly gains: { gain: { value: number } }[] = [];
    static readonly routed: unknown[] = [];
    static last: FakeAudioContext | null = null;
    resumes = 0;
    state = FakeAudioContext.state;
    destination = {};
    private readonly listeners: (() => void)[] = [];

    constructor() {
        if (FakeAudioContext.fail) throw new Error('no audio');
        FakeAudioContext.last = this;
    }
    addEventListener(_: string, listener: () => void): void {
        this.listeners.push(listener);
    }
    resume(): Promise<void> {
        // Starts once the page may play sound (a user gesture).
        this.resumes++;
        this.setState(FakeAudioContext.state);
        return Promise.resolve();
    }
    /** The browser changes the state of the context, as when it suspends it. */
    setState(state: AudioContextState): void {
        if (state === this.state) return;
        this.state = state;
        for (const listener of [...this.listeners]) listener();
    }
    createGain() {
        const gain = { gain: { value: 1 }, connect: (to: unknown) => to };
        FakeAudioContext.gains.push(gain);
        return gain;
    }
    createMediaElementSource(element: unknown) {
        FakeAudioContext.routed.push(element);
        return { connect: (to: unknown) => to };
    }
}

const event = (type: WorkerEvent['__adswap']) => ({ __adswap: type, channel: 'c' }) as WorkerEvent;
const adFree = (available: boolean): WorkerEvent => ({ __adswap: 'ad-free-player', channel: 'c', available });
/** Lets the mirror's async start finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('createPbypMirror', () => {
    beforeEach(() => {
        mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
        FakeAudioContext.state = 'running';
        FakeAudioContext.fail = false;
        FakeAudioContext.gains.length = 0;
        FakeAudioContext.routed.length = 0;
        (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
    });
    afterEach(() => {
        mock.timers.reset();
        delete (globalThis as { AudioContext?: unknown }).AudioContext;
    });

    test('shows the live over the ad, silences the ad and leaves the volume to Twitch', async () => {
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();

        const overlay = page.overlay!;
        assert.ok(overlay.isConnected);
        assert.equal(overlay.srcObject !== null, true);
        assert.equal(overlay.volume, 0.5);
        assert.equal(overlay.muted, false);
        assert.equal(page.main.muted, false);
        assert.deepEqual(FakeAudioContext.routed, [page.main]);
        assert.equal(FakeAudioContext.gains[0]!.gain.value, 0);
        assert.deepEqual(
            page.head.map((s) => s.textContent),
            [PBYP_HIDDEN_CSS],
        );
        assert.deepEqual(page.mirrored, [true]);

        page.main.set(0.9, false);
        assert.equal(overlay.volume, 0.9);
        assert.equal(page.main.muted, false);
        page.main.set(0.9, true);
        assert.equal(overlay.muted, true);

        // Twitch closes the small player at the end of the ad, leaving its element stopped.
        page.small!.paused = true;
        mock.timers.tick(250);
        assert.equal(overlay.isConnected, false);
        assert.equal(overlay.srcObject, null);
        assert.equal(page.small!.stopped, 2);
        assert.equal(page.head.length, 0);
        assert.equal(page.main.listenerCount, 0);
        assert.equal(FakeAudioContext.gains[0]!.gain.value, 1);
        assert.deepEqual(page.mirrored, [true, false]);
        assert.ok(page.logs.includes('picture-by-picture mirror removed'));

        // Disarmed: the small player playing again starts nothing until the next ad.
        page.small!.paused = false;
        mock.timers.tick(1000);
        await settle();
        assert.equal(page.main.next.length, 1);

        // The same main video is not routed through Web Audio twice.
        page.onEvent(event('ad-shown'));
        await settle();
        assert.equal(page.main.next.length, 2);
        assert.equal(FakeAudioContext.routed.length, 1);
        assert.equal(FakeAudioContext.gains[0]!.gain.value, 0);
    });

    test('waits for the small player to play before showing it', async () => {
        const page = new FakePage();
        const small = page.small!;
        page.small = null;
        page.onEvent(event('ad-shown'));
        await settle();
        page.small = small;
        small.readyState = 1;
        mock.timers.tick(250);
        await settle();
        assert.equal(page.main.next.length, 0);
        small.readyState = 4;
        mock.timers.tick(250);
        await settle();
        assert.ok(page.overlay?.isConnected);
        // A second ad-shown while armed changes nothing.
        page.onEvent(event('ad-shown'));
        await settle();
        assert.equal(page.main.next.length, 1);
    });

    test('mutes the main video instead when Web Audio may not play sound yet', async () => {
        FakeAudioContext.state = 'suspended';
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();

        const overlay = page.overlay!;
        assert.equal(page.main.muted, true);
        assert.equal(overlay.muted, false);
        assert.equal(FakeAudioContext.routed.length, 0);

        // Unmuting Twitch's player unmutes the live and keeps the ad muted.
        overlay.muted = true;
        page.main.set(0.7, false);
        assert.equal(overlay.muted, false);
        assert.equal(overlay.volume, 0.7);
        assert.equal(page.main.muted, true);
        page.main.set(0.7, true);
        assert.equal(overlay.muted, false);

        // An ad-free stream replaces the ad: the main video gets the live's mute back.
        overlay.muted = true;
        page.onEvent(event('ad-swapped'));
        assert.equal(overlay.isConnected, false);
        assert.equal(page.main.muted, true);
        assert.deepEqual(page.mirrored, [true, false]);
    });

    test("moves to Web Audio on the user's first click, giving the volume back to Twitch's controls", async () => {
        FakeAudioContext.state = 'suspended';
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();
        const overlay = page.overlay!;
        assert.equal(page.main.muted, true);
        assert.equal(page.gestureListeners, 2);

        // Unmuted from Twitch's controls before the click: the live plays, the main video stays muted.
        page.main.set(0.7, false);
        assert.equal(page.main.muted, true);
        assert.equal(overlay.muted, false);

        // The click lets Web Audio start: the ad is silenced through it and the main video unmuted, as the live is.
        FakeAudioContext.state = 'running';
        page.click();
        await settle();
        assert.deepEqual(FakeAudioContext.routed, [page.main]);
        assert.equal(FakeAudioContext.gains[0]!.gain.value, 0);
        assert.equal(page.main.muted, false);
        assert.equal(page.gestureListeners, 0);
        assert.ok(page.logs.includes("ad silenced through Web Audio: Twitch's volume controls work again"));

        // Twitch's controls now change the live's volume and mute, and stay as set.
        page.main.set(0.3, false);
        assert.equal(overlay.volume, 0.3);
        assert.equal(page.main.muted, false);
        page.main.set(0.3, true);
        assert.equal(overlay.muted, true);
        assert.equal(page.main.muted, true);

        page.onEvent(event('ad-swapped'));
        assert.equal(FakeAudioContext.gains[0]!.gain.value, 1);
    });

    test('starts Web Audio again when the browser suspends it, as the main video plays through it', async () => {
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();
        page.onEvent(event('ad-swapped'));
        assert.deepEqual(FakeAudioContext.routed, [page.main]);
        assert.equal(page.gestureListeners, 0);

        // Suspended, with no user gesture to start it again: it waits for the next click.
        FakeAudioContext.state = 'suspended';
        const resumes = FakeAudioContext.last!.resumes;
        FakeAudioContext.last!.setState('suspended');
        assert.equal(FakeAudioContext.last!.resumes, resumes + 1);
        assert.equal(page.gestureListeners, 2);
        assert.ok(page.logs.includes('Web Audio suspended: starting it again'));

        FakeAudioContext.state = 'running';
        page.click();
        await settle();
        assert.equal(FakeAudioContext.last!.state, 'running');
        assert.equal(page.gestureListeners, 0);

        // Suspended while the page may start it again: no click needed.
        FakeAudioContext.last!.setState('suspended');
        await settle();
        assert.equal(FakeAudioContext.last!.state, 'running');
        assert.equal(page.gestureListeners, 0);
    });

    test('stops waiting for a click once the mirror is removed', async () => {
        FakeAudioContext.state = 'suspended';
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();
        assert.equal(page.gestureListeners, 2);
        page.onEvent(event('ad-swapped'));
        assert.equal(page.gestureListeners, 0);
        assert.equal(FakeAudioContext.routed.length, 0);
    });

    test('mutes the main video when Web Audio is unavailable', async () => {
        FakeAudioContext.fail = true;
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();
        assert.equal(page.main.muted, true);
        assert.ok(page.logs.some((line) => line.startsWith('Web Audio unavailable:')));
    });

    test('gives up when the small player cannot be captured', async () => {
        const page = new FakePage();
        page.small!.captureError = new Error('denied');
        page.onEvent(event('ad-shown'));
        await settle();
        assert.equal(page.overlay, undefined);
        assert.ok(page.logs.some((line) => line.startsWith('picture-by-picture mirror unavailable:')));
        page.small!.captureError = null;
        mock.timers.tick(1000);
        await settle();
        assert.equal(page.overlay, undefined);
    });

    test('drops a capture when the ad is replaced while Web Audio starts', async () => {
        FakeAudioContext.state = 'suspended';
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        page.onEvent(event('ad-stripped'));
        await settle();
        assert.equal(page.overlay, undefined);
        assert.equal(page.small!.stopped, 2);
        assert.deepEqual(page.mirrored, []);
    });

    test('shows the live of a new small player, and of a new main video', async () => {
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();
        const first = page.overlay!;
        page.small = new FakeVideo();
        mock.timers.tick(250);
        await settle();
        assert.equal(first.isConnected, false);
        assert.ok(page.overlay !== first && page.overlay!.isConnected);

        const old = page.main;
        page.main = new FakeVideo();
        mock.timers.tick(250);
        await settle();
        assert.equal(old.next.at(-1)!.isConnected, false);
        assert.ok(page.overlay!.isConnected);
        assert.deepEqual(page.mirrored, [true, false, true, false, true]);
    });

    test('stops some time after the end of the break if the small player stays open', async () => {
        const page = new FakePage();
        page.onEvent(event('ad-end'));
        page.onEvent(adFree(true));
        page.onEvent(event('ad-shown'));
        await settle();
        page.onEvent(event('ad-end'));
        mock.timers.tick(14_750);
        assert.ok(page.overlay!.isConnected);
        mock.timers.tick(500);
        assert.equal(page.overlay!.isConnected, false);
    });

    test('stops after ten minutes with no end of the break', async () => {
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();
        mock.timers.tick(10 * 60_000 + 250);
        assert.equal(page.overlay!.isConnected, false);
    });

    test('shows the small player only while its playlist is ad-free', async () => {
        const page = new FakePage();
        page.onEvent(adFree(false));
        page.onEvent(event('ad-shown'));
        await settle();
        mock.timers.tick(1000);
        await settle();
        assert.equal(page.overlay, undefined);

        page.onEvent(adFree(true));
        await settle();
        const first = page.overlay!;
        assert.ok(first.isConnected);

        // The small player gets an ad of its own: the main player's ad is shown again, and the mirror stays armed.
        page.onEvent(adFree(false));
        assert.equal(first.isConnected, false);
        assert.ok(page.logs.includes('the picture-by-picture player has an ad too: not showing it'));
        mock.timers.tick(1000);
        await settle();
        assert.equal(page.main.next.length, 1);

        page.onEvent(adFree(true));
        await settle();
        assert.ok(page.overlay !== first && page.overlay!.isConnected);
        assert.deepEqual(page.mirrored, [true, false, true]);
    });

    test('forgets an ad-free small player when a new break starts', async () => {
        const page = new FakePage();
        page.onEvent(event('ad-start'));
        page.onEvent(event('ad-shown'));
        await settle();
        assert.equal(page.overlay, undefined);
        page.onEvent(adFree(true));
        await settle();
        assert.ok(page.overlay!.isConnected);
    });

    test('forgets an ad-free small player when the break ends: the mirror up stays, a later one is not shown', async () => {
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        await settle();
        page.onEvent(event('ad-end'));
        assert.ok(page.overlay!.isConnected);
        mock.timers.tick(15_250);
        assert.equal(page.overlay!.isConnected, false);
        // The next break, its `ad-start` missed.
        page.onEvent(event('ad-shown'));
        await settle();
        mock.timers.tick(1000);
        await settle();
        assert.equal(page.main.next.length, 1);
    });

    test('drops a capture when the small player gets an ad while Web Audio starts', async () => {
        FakeAudioContext.state = 'suspended';
        const page = new FakePage();
        page.onEvent(event('ad-shown'));
        page.onEvent(adFree(false));
        await settle();
        assert.equal(page.overlay, undefined);
        assert.equal(page.small!.stopped, 2);
    });

    test('a mirror that fails to start is taken down, and the error stays in the log', async () => {
        const page = new FakePage();
        const appendChild = page.doc.head!.appendChild;
        (page.doc.head as { appendChild: unknown }).appendChild = () => {
            throw new Error('no head');
        };
        page.onEvent(event('ad-shown'));
        await settle();
        assert.equal(page.overlay?.isConnected, false);
        assert.equal(page.small!.stopped, 2);
        assert.deepEqual(page.mirrored, []);
        assert.ok(page.logs.some((line) => line.startsWith('picture-by-picture mirror failed:')));
        assert.equal(page.gestureListeners, 0);
        // Disarmed: a later break can start it again.
        (page.doc.head as { appendChild: unknown }).appendChild = appendChild;
        page.onEvent(event('ad-shown'));
        await settle();
        assert.equal(page.overlay?.isConnected, true);
    });

    test('an error in the page never comes out of the event handler or the timer', () => {
        const broken = () => {
            throw new Error('broken DOM');
        };
        const page = new FakePage();
        (page.doc as { querySelector: unknown }).querySelector = broken;
        assert.doesNotThrow(() => page.onEvent(event('ad-shown')));
        assert.ok(page.logs.some((line) => line.startsWith('picture-by-picture mirror failed:')));

        // The page breaks once the mirror is armed: the next check fails, logs once and disarms.
        const later = new FakePage();
        later.onEvent(event('ad-shown'));
        (later.doc as { querySelector: unknown }).querySelector = broken;
        assert.doesNotThrow(() => mock.timers.tick(1000));
        const failures = () => later.logs.filter((line) => line.startsWith('picture-by-picture mirror failed:')).length;
        assert.equal(failures(), 1);
        mock.timers.tick(1000);
        assert.equal(failures(), 1);
    });
});
