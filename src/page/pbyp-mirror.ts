// During a pre-roll with no ad-free source, the main player plays the ad whole (the worker's "ads left in": cut short,
// Twitch's ad UI would stay up until a reload, and a reloaded player gets a pre-roll of its own). Twitch may then open
// a small "picture-by-picture" player beside the chat with the live, muted. The live is mirrored over the main player,
// its sound included, and the small player hidden: the ad plays on under it, silenced, and Twitch closes the small player
// and its ad UI by itself once the ad is over. The small player can get an ad of its own: it is only mirrored while the
// worker reports its playlist ad-free (`ad-free-player`), and mirrored again once it is.

import { reportError, type Logger } from '../log.ts';
import type { WorkerEvent } from '../messages.ts';

export const PBYP_VIDEO_SELECTOR = '.picture-by-picture-player video';
export const MAIN_VIDEO_SELECTOR = '.video-player__container video';

/**
 * Hides the small player while it is mirrored, and gives its room in the chat column back to the chat: out of the flow,
 * at its place and size, under the chat. Not `display: none`, zero size or off screen: its video must keep playing.
 */
export const PBYP_HIDDEN_CSS =
    '.picture-by-picture-player { position: absolute !important; width: 100% !important; z-index: -1 !important; ' +
    'opacity: 0 !important; pointer-events: none !important; }';

/** How long the mirror waits for the small player to close after the worker saw the break end. */
const END_GRACE_MS = 15_000;
const TICK_MS = 250;
/** Longest a mirror stays armed with no end of the break seen. */
const MAX_ARMED_MS = 10 * 60_000;

/**
 * What a worker event does to the mirror: `start` once the main player is served the ad, `stop` when it is served an
 * ad-free stream instead or is reloaded, `end` (stop once Twitch closes the small player) when the break is over,
 * `clean` and `ads` when the small player's playlist becomes ad-free or gets an ad.
 */
export function pbypMirrorAction(event: WorkerEvent): 'start' | 'stop' | 'end' | 'clean' | 'ads' {
    switch (event.__adswap) {
        case 'ad-free-player':
            return event.available ? 'clean' : 'ads';
        case 'ad-shown':
            return 'start';
        case 'ad-start':
        case 'ad-swapped':
        case 'ad-stripped':
        case 'reload-player':
            return 'stop';
        case 'ad-end':
            return 'end';
    }
}

type CapturableVideo = HTMLVideoElement & { captureStream?(): MediaStream; mozCaptureStream?(): MediaStream };

interface Mirror {
    main: HTMLVideoElement;
    small: HTMLVideoElement;
    overlay: HTMLVideoElement;
    stream: MediaStream;
    style: HTMLStyleElement;
    /** Silences the ad, or null when the main video is muted instead. */
    gain: GainNode | null;
    onVolume: () => void;
    /** While the main video is muted instead: moves to `gain` on the user's next click or key press. */
    onGesture: (() => void) | null;
}

/** The events that let a page start Web Audio. */
const GESTURES = ['pointerdown', 'keydown'] as const;

/** Banner text while the live of the picture-by-picture player is shown over the ad. */
export const PBYP_MIRROR_TEXT = 'Ad silenced: showing the live from the small player';

/** `onMirror` is told when the live starts (true) and stops (false) being shown over the ad. */
export function createPbypMirror(
    doc: Document,
    log: Logger,
    onMirror: (on: boolean) => void = () => {},
): (event: WorkerEvent) => void {
    let timer: ReturnType<typeof setInterval> | null = null;
    let endBy = Number.POSITIVE_INFINITY;
    let mirror: Mirror | null = null;
    let starting = false;
    /** Whether the worker reports the small player's playlist ad-free, in the current break. */
    let clean = false;
    let audio: AudioContext | null = null;
    const gains = new WeakMap<HTMLVideoElement, GainNode>();
    /** The context `keepRunning` watches. */
    let kept: AudioContext | null = null;

    /**
     * A gain node the main video's sound goes through, to silence the ad while leaving its volume and mute to Twitch's
     * controls, which the live then follows. Null when the page may not play sound through Web Audio (no user gesture
     * yet): a video routed through it would stay silent, so its sound is left alone.
     */
    async function gainOf(main: HTMLVideoElement): Promise<GainNode | null> {
        const known = gains.get(main);
        if (known) return known;
        try {
            audio ??= new AudioContext();
            if (audio.state !== 'running') {
                await Promise.race([audio.resume(), new Promise((resolve) => setTimeout(resolve, 300))]);
            }
            if (audio.state !== 'running') return null;
            const gain = audio.createGain();
            audio.createMediaElementSource(main).connect(gain).connect(audio.destination);
            keepRunning(audio);
            gains.set(main, gain);
            return gain;
        } catch (err) {
            log('Web Audio unavailable:', err);
            return null;
        }
    }

    /**
     * The main video's sound goes through `ctx` for good once routed, so a suspended context leaves it silent: start it
     * again at once, or on the user's next click or key press when the browser asks for one.
     */
    function keepRunning(ctx: AudioContext): void {
        if (kept === ctx) return;
        kept = ctx;
        const resume = () => void ctx.resume().catch(() => {});
        let waiting = false;
        ctx.addEventListener('statechange', () => {
            const stopped = ctx.state !== 'running' && ctx.state !== 'closed';
            if (stopped === waiting) return;
            waiting = stopped;
            for (const type of GESTURES) {
                if (stopped) doc.addEventListener(type, resume, true);
                else doc.removeEventListener(type, resume, true);
            }
            if (!stopped) return;
            log('Web Audio suspended: starting it again');
            resume();
        });
    }

    async function begin(main: HTMLVideoElement, small: HTMLVideoElement): Promise<void> {
        const video = small as CapturableVideo;
        let stream: MediaStream;
        try {
            stream = video.captureStream ? video.captureStream() : video.mozCaptureStream!();
        } catch (err) {
            log('picture-by-picture mirror unavailable:', err);
            disarm();
            return;
        }
        const gain = await gainOf(main);
        if (timer === null || mirror !== null || !clean) {
            for (const track of stream.getTracks()) track.stop();
            return;
        }
        const overlay = doc.createElement('video');
        let style: HTMLStyleElement | null = null;
        try {
            overlay.autoplay = true;
            overlay.playsInline = true;
            overlay.style.cssText =
                'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;pointer-events:none;';
            overlay.srcObject = stream;
            overlay.muted = main.muted;
            overlay.volume = main.volume;
            main.after(overlay);
            overlay.play().catch(() => {});
            style = doc.createElement('style');
            style.textContent = PBYP_HIDDEN_CSS;
            (doc.head ?? doc.documentElement).appendChild(style);
            const started: Mirror = {
                main,
                small,
                overlay,
                stream,
                style,
                gain: null,
                onVolume: () => {},
                onGesture: null,
            };
            mirror = started;
            if (gain) {
                silenceThrough(started, gain);
                log('ad playing silenced under the live of the picture-by-picture player');
            } else {
                // Twitch's mute button follows the main video: unmuting it during the ad unmutes the live instead, but
                // Twitch then shows the player muted, its volume at 0. The user's first click or key press lets Web Audio
                // start: the ad is then silenced through it, and Twitch's controls work again.
                main.muted = true;
                started.onVolume = () => {
                    overlay.volume = main.volume;
                    if (!main.muted) {
                        overlay.muted = false;
                        main.muted = true;
                    }
                };
                main.addEventListener('volumechange', started.onVolume);
                started.onGesture = () => void upgrade(started);
                for (const type of GESTURES) doc.addEventListener(type, started.onGesture, true);
                log('ad playing muted under the live of the picture-by-picture player (no Web Audio before a click)');
            }
            onMirror(true);
        } catch (err) {
            // Takes down whatever was put up, then lets `tick` log the error and disarm.
            if (mirror) unmirror();
            else {
                for (const track of stream.getTracks()) track.stop();
                overlay.remove();
                style?.remove();
            }
            throw err;
        }
    }

    /** Silences the ad with `gain` and leaves the volume and mute of the main video, which the live follows, to Twitch. */
    function silenceThrough(m: Mirror, gain: GainNode): void {
        const { main, overlay } = m;
        gain.gain.value = 0;
        main.removeEventListener('volumechange', m.onVolume);
        m.gain = gain;
        m.onVolume = () => {
            overlay.volume = main.volume;
            overlay.muted = main.muted;
        };
        main.addEventListener('volumechange', m.onVolume);
    }

    function stopGestures(m: Mirror): void {
        if (!m.onGesture) return;
        for (const type of GESTURES) doc.removeEventListener(type, m.onGesture, true);
        m.onGesture = null;
    }

    /** Called in a user gesture, which `gainOf` needs: Web Audio is resumed before its first `await`. */
    async function upgrade(m: Mirror): Promise<void> {
        const gain = await gainOf(m.main);
        if (mirror !== m || !gain || m.gain) return;
        stopGestures(m);
        silenceThrough(m, gain);
        // The live's mute goes back to the main video, whose sound now goes through the silenced gain.
        m.main.muted = m.overlay.muted;
        log("ad silenced through Web Audio: Twitch's volume controls work again");
    }

    function unmirror(): void {
        if (!mirror) return;
        const m = mirror;
        const { main, overlay, stream, style, gain, onVolume } = m;
        mirror = null;
        stopGestures(m);
        main.removeEventListener('volumechange', onVolume);
        if (gain) gain.gain.value = 1;
        else main.muted = overlay.muted;
        for (const track of stream.getTracks()) track.stop();
        overlay.srcObject = null;
        overlay.remove();
        style.remove();
        log('picture-by-picture mirror removed');
        onMirror(false);
    }

    function disarm(): void {
        if (timer !== null) clearInterval(timer);
        timer = null;
        endBy = Number.POSITIVE_INFINITY;
        unmirror();
    }

    /** Logs an error of the mirror and takes it down: it must never reach Twitch's player. */
    function fail(err: unknown): void {
        try {
            disarm();
            reportError(log, 'picture-by-picture mirror failed:', err);
        } catch {
            // Nothing more can be done.
        }
    }

    function tick(): void {
        try {
            check();
        } catch (err) {
            fail(err);
        }
    }

    function check(): void {
        // Twitch closes the small player once the ad is over, but may leave its element in place, stopped and empty.
        const found = doc.querySelector<HTMLVideoElement>(PBYP_VIDEO_SELECTOR);
        const small = found && !found.paused && found.videoWidth > 0 ? found : null;
        const main = doc.querySelector<HTMLVideoElement>(MAIN_VIDEO_SELECTOR);
        if (mirror && (mirror.small !== small || mirror.main !== main || !mirror.overlay.isConnected)) {
            // Twitch closed the small player (the ad is over) or replaced a video.
            const closed = small === null;
            unmirror();
            if (closed) return disarm();
        }
        if (Date.now() > endBy) return disarm();
        if (!mirror && !starting && clean && small && main && small.readyState >= 2) {
            starting = true;
            void begin(main, small)
                .catch(fail)
                .finally(() => (starting = false));
        }
    }

    return (event) => {
        try {
            handle(event);
        } catch (err) {
            fail(err);
        }
    };

    function handle(event: WorkerEvent): void {
        const action = pbypMirrorAction(event);
        if (event.__adswap === 'ad-start') clean = false;
        if (action === 'clean' || action === 'ads') {
            clean = action === 'clean';
            if (!clean && mirror) {
                log('the picture-by-picture player has an ad too: not showing it');
                unmirror();
            }
            if (clean && timer !== null) tick();
            return;
        }
        if (action === 'stop') return disarm();
        if (action === 'end') {
            // Only the next break's reports say anything of the small player. A mirror already up stays.
            clean = false;
            if (timer !== null) endBy = Date.now() + END_GRACE_MS;
            return;
        }
        if (timer !== null) return;
        endBy = Date.now() + MAX_ARMED_MS;
        timer = setInterval(tick, TICK_MS);
        tick();
    }
}
