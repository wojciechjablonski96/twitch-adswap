// Twitch can play an ad in a `<video>` of its own, apart from the player and its playlist: beside the player or above
// the chat, while the live goes on in the main player. The worker never sees it (no HLS playlist), so these videos are
// found on the page, hidden, muted and paused. Twitch reuses video elements: one that no longer plays an ad is given
// back as it was.

import { reportError, type Logger } from '../log.ts';
import { MAIN_VIDEO_SELECTOR } from './pbyp-mirror.ts';

/** Set on a video hidden as an ad: `muted` if AdSwap muted it, `hidden` if it was muted already. */
export const AD_VIDEO_ATTRIBUTE = 'data-adswap-ad-video';
const TICK_MS = 500;

/** Hosts serving Twitch's own media: a video from them is never taken for an ad by its label alone. */
const TWITCH_HOSTS = ['twitch.tv', 'ttvnw.net', 'twitchcdn.net', 'jtvnw.net'];

function hostOf(url: string): string | null {
    try {
        return new URL(url).hostname.toLowerCase();
    } catch {
        return null;
    }
}

const onDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** True for a URL on the host of Twitch's separate video ads (`media-amazon.com` and its subdomains). */
export function isAdVideoUrl(url: string): boolean {
    const host = hostOf(url);
    return host !== null && onDomain(host, 'media-amazon.com');
}

/** True for an `aria-label` Twitch gives its video ads. */
export function isAdLabel(label: string | null | undefined): boolean {
    const text = (label ?? '').trim().toLowerCase();
    return text === 'video advertisement' || text.startsWith('this advertisement');
}

/** The sources a video plays or is set to play: `currentSrc`, its `src` attribute and its `<source>` children. */
export function videoSources(video: HTMLVideoElement): string[] {
    const sources = [video.currentSrc, video.getAttribute('src')];
    for (const source of video.querySelectorAll('source')) sources.push(source.getAttribute('src'));
    return sources.filter((src): src is string => !!src);
}

function hasAdLabel(video: HTMLVideoElement, doc: Document): boolean {
    if (isAdLabel(video.getAttribute('aria-label'))) return true;
    const ids = video.getAttribute('aria-labelledby')?.split(/\s+/) ?? [];
    return ids.some((id) => id !== '' && isAdLabel(doc.getElementById(id)?.textContent));
}

/**
 * True if `video` plays one of Twitch's separate ads: a source on the ad host, or an ad label on a video that is not
 * the main player and plays a source that is neither a `blob:` (the player's own streams) nor on a Twitch host.
 */
export function isSeparateAdVideo(video: HTMLVideoElement, doc: Document): boolean {
    const sources = videoSources(video);
    if (sources.some(isAdVideoUrl)) return true;
    if (video === doc.querySelector(MAIN_VIDEO_SELECTOR)) return false;
    const foreign = sources.some((src) => {
        if (src.startsWith('blob:')) return false;
        const host = hostOf(src);
        return host !== null && !TWITCH_HOSTS.some((domain) => onDomain(host, domain));
    });
    return foreign && hasAdLabel(video, doc);
}

/**
 * Checks the page's videos now and every 500 ms: hides, mutes and pauses the separate ads (again at every check, as
 * Twitch may show or play them again), and gives back a video it hid that no longer plays an ad. Returns the check.
 */
export function hideSeparateVideoAds(doc: Document, log: Logger): () => void {
    const check = (video: HTMLVideoElement) => {
        const mark = video.getAttribute(AD_VIDEO_ATTRIBUTE);
        if (isSeparateAdVideo(video, doc)) {
            if (mark === null) {
                video.setAttribute(AD_VIDEO_ATTRIBUTE, video.muted ? 'hidden' : 'muted');
                log('separate video ad hidden');
            }
            if (video.style.getPropertyValue('display') !== 'none') {
                video.style.setProperty('display', 'none', 'important');
            }
            video.muted = true;
            if (!video.paused) video.pause();
        } else if (mark !== null) {
            video.removeAttribute(AD_VIDEO_ATTRIBUTE);
            video.style.removeProperty('display');
            if (mark === 'muted') video.muted = false;
            log('video no longer an ad: shown again');
        }
    };
    const sweep = () => {
        for (const video of doc.querySelectorAll('video')) {
            // One video that throws must not stop the check of the others, nor throw out of the timer.
            try {
                check(video);
            } catch (err) {
                reportError(log, 'could not check a video:', err);
            }
        }
    };
    sweep();
    setInterval(sweep, TICK_MS);
    return sweep;
}
