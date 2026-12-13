// During a pre-roll with no ad-free source, the main player plays the ad whole (the worker's "ads left in": cut short,
// Twitch's ad UI would stay up until a reload, and a reloaded player gets a pre-roll of its own). Twitch may then open
// a small "picture-by-picture" player beside the chat with the live, muted. The live is mirrored over the main player,
// its sound included, and the small player hidden: the ad plays on under it, silenced, and Twitch closes the small player
// and its ad UI by itself once the ad is over. The small player can get an ad of its own: it is only mirrored while the
// worker reports its playlist ad-free (`ad-free-player`), and mirrored again once it is.

import type { Logger } from '../log.ts';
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
}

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
    /** Whether the worker reports the small player's playlist ad-free. */
    let clean = false;
    let audio: AudioContext | null = null;
    const gains = new WeakMap<HTMLVideoElement, GainNode>();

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
            gains.set(main, gain);
            return gain;
        } catch (err) {
            log('Web Audio unavailable:', err);
            return null;
        }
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
        overlay.autoplay = true;
        overlay.playsInline = true;
        overlay.style.cssText =
            'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;pointer-events:none;';
        overlay.srcObject = stream;
        overlay.muted = main.muted;
        overlay.volume = main.volume;
        let onVolume: () => void;
        if (gain) {
            gain.gain.value = 0;
            onVolume = () => {
                overlay.volume = main.volume;
                overlay.muted = main.muted;
            };
        } else {
            // Twitch's mute button follows the main video: unmuting it during the ad unmutes the live instead.
            main.muted = true;
            onVolume = () => {
                overlay.volume = main.volume;
                if (!main.muted) {
                    overlay.muted = false;
                    main.muted = true;
                }
            };
        }
        main.addEventListener('volumechange', onVolume);
        main.after(overlay);
        overlay.play().catch(() => {});
        const style = doc.createElement('style');
        style.textContent = PBYP_HIDDEN_CSS;
        (doc.head ?? doc.documentElement).appendChild(style);
        mirror = { main, small, overlay, stream, style, gain, onVolume };
        log('ad playing silenced under the live of the picture-by-picture player');
        onMirror(true);
    }

    function unmirror(): void {
        if (!mirror) return;
        const { main, overlay, stream, style, gain, onVolume } = mirror;
        mirror = null;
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

    function tick(): void {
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
            void begin(main, small).finally(() => (starting = false));
        }
    }

    return (event) => {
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
            if (timer !== null) endBy = Date.now() + END_GRACE_MS;
            return;
        }
        if (timer !== null) return;
        endBy = Date.now() + MAX_ARMED_MS;
        timer = setInterval(tick, TICK_MS);
        tick();
    };
}
