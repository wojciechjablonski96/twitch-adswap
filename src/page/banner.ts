// Small notice shown on the player during ad breaks.

import type { WorkerEvent } from '../messages.ts';

/** Text to show for a worker event; null hides the notice. */
export function bannerText(event: WorkerEvent): string | null {
    switch (event.__adswap) {
        case 'ad-start':
            return 'Ad detected, looking for a clean stream…';
        case 'ad-swapped':
            return `Ad blocked (backup stream: ${event.playerType})`;
        case 'ad-stripped':
            return 'Ad removed: the video may pause for a few seconds';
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
