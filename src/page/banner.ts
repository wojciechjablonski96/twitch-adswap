// Small notice shown on the player during ad breaks.

import type { NoticeEvent } from '../messages.ts';

/** Text to show for a worker event; null hides the notice. */
export function bannerText(event: NoticeEvent): string | null {
    switch (event.__adswap) {
        case 'ad-start':
            return 'Ad detected, looking for a clean stream…';
        case 'ad-swapped':
            return `Ad blocked (backup stream: ${event.playerType})`;
        case 'ad-stripped':
            return 'Ad removed: the video may pause for a few seconds';
        case 'ad-shown':
            return 'No ad-free stream right now: the ad plays';
        case 'ad-end':
        case 'reload-player':
            return null;
    }
}

export function createBanner(doc: Document): (text: string | null) => void {
    let banner: HTMLDivElement | null = null;

    return (text) => {
        if (text === null) {
            banner?.remove();
            banner = null;
            return;
        }
        const host = doc.querySelector('.video-player__container, .video-player');
        if (!host) return;
        if (!banner?.isConnected) {
            banner = doc.createElement('div');
            banner.style.cssText =
                'position:absolute;top:10px;left:10px;z-index:9999;padding:4px 10px;border-radius:4px;' +
                'background:rgba(0,0,0,.7);color:#fff;font:600 12px/1.4 sans-serif;pointer-events:none;';
            host.appendChild(banner);
        }
        banner.textContent = text;
    };
}

/**
 * Twitch's own ad notice on the player ("… right after this ad break") with its countdown, and the ad's "Learn more"
 * button. That button has no name but its translated label: it is the lone button of a block that follows the one with
 * the notice in the player's overlay. Nor has the "Ad ⓘ" button at the top right of the video: it is the lone button of
 * a block that follows the notice's, under the same parent.
 */
export const TWITCH_AD_UI_CSS =
    'div:has(> [data-a-target="video-ad-label"]), [data-a-target="video-ad-label"], ' +
    '[data-a-target="video-ad-countdown"], ' +
    'div:has(> [data-a-target="video-ad-label"]) ~ div:has(> button:only-child), ' +
    '.video-player__overlay > :has([data-a-target="video-ad-label"]) ~ :has(> div:only-child > button:only-child) ' +
    '{ display: none !important; }';

/**
 * Twitch's ad UI left up by a pre-roll cut short with no reload (`config.prerollSwap`): its notice and the small
 * player it opens for the ad. Hidden from the swap to the next break, as only a reload would close it.
 */
export const TWITCH_PREROLL_UI_CSS = `${TWITCH_AD_UI_CSS} .picture-by-picture-player { display: none !important; }`;

/**
 * Whether Twitch's ad UI left up by a pre-roll cut short must be hidden after a worker event (true from such a swap,
 * false from the next break), or null to leave it as it is.
 */
export function hidesPrerollUi(event: NoticeEvent): boolean | null {
    if (event.__adswap === 'ad-swapped' && event.preroll) return true;
    if (event.__adswap === 'ad-start') return false;
    return null;
}

/**
 * Whether Twitch's ad notice must be hidden after a worker event, or null to leave it as it is. It is hidden while an
 * ad-free stream plays in place of the ad: Twitch still counts down the ad it believes is playing.
 */
export function hidesTwitchAdUi(event: NoticeEvent): boolean | null {
    switch (event.__adswap) {
        case 'ad-swapped':
            return true;
        case 'ad-start':
        case 'ad-stripped':
        case 'ad-shown':
        case 'ad-end':
            return false;
        case 'reload-player':
            return null;
    }
}

export function createTwitchAdUiHider(doc: Document, css = TWITCH_AD_UI_CSS): (hide: boolean) => void {
    let style: HTMLStyleElement | null = null;

    return (hide) => {
        if (!hide) {
            style?.remove();
            style = null;
            return;
        }
        if (style?.isConnected) return;
        style = doc.createElement('style');
        style.textContent = css;
        (doc.head ?? doc.documentElement).appendChild(style);
    };
}

/**
 * Twitch's display ads on the player (its "stream display ads", e.g. a Turbo upsell in a band under the video). They
 * come and go with no ad break and no player reload removes them, so they are always hidden, and the video, which
 * Twitch shrinks and moves to make room for them (`video-player--stream-display-ad_*`), gets the whole player back.
 */
export const TWITCH_DISPLAY_AD_CSS =
    '[data-test-selector="sda-wrapper"], .stream-display-ad__wrapper { display: none !important; } ' +
    '[class*="video-player--stream-display-ad"] { inset: 0 !important; width: 100% !important; ' +
    'height: 100% !important; transform: none !important; }';

export function hideTwitchDisplayAds(doc: Document): void {
    const style = doc.createElement('style');
    style.textContent = TWITCH_DISPLAY_AD_CSS;
    (doc.head ?? doc.documentElement).appendChild(style);
}
