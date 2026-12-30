// What the page does with the events of the workers (and of the hook on the page): one banner, one set of ad UI hiders
// and one mirror, whatever the number of players on the page.

import type { Logger } from '../log.ts';
import type { WorkerEvent } from '../messages.ts';
import { bannerText, hidesPrerollUi, hidesTwitchAdUi } from './banner.ts';
import { PBYP_MIRROR_TEXT } from './pbyp-mirror.ts';

type ReloadRequest = Extract<WorkerEvent, { __adswap: 'reload-player' }>;

export interface PageEventsDeps {
    log: Logger;
    /** Whether the page can be showing this channel. */
    showsChannel: (channel: string) => boolean;
    /** The picture-by-picture mirror (`createPbypMirror`). */
    mirror: (event: WorkerEvent) => void;
    /** Carries out a reload request; it checks the channel itself. */
    reload: (event: ReloadRequest) => void;
    showBanner: (text: string | null) => void;
    hideTwitchAdUi: (hide: boolean) => void;
    hidePrerollUi: (hide: boolean) => void;
    /** Told of the start and the end of each break. */
    onBreak: (channel: string, started: boolean) => void;
}

export interface PageEvents {
    onEvent: (event: WorkerEvent) => void;
    /** The mirror started (true) or stopped (false) showing the live over the ad: the banner says so meanwhile. */
    onMirror: (on: boolean) => void;
    /** Ad breaks seen, so a check of Twitch's ad UI left over from one break is dropped once the next one starts. */
    adBreaks: () => number;
}

export function createPageEvents(deps: PageEventsDeps): PageEvents {
    const { log, showsChannel, mirror, reload, showBanner, hideTwitchAdUi, hidePrerollUi, onBreak } = deps;
    let adBreaks = 0;
    /** Channels in a break the page was told of while it could show them. */
    const inBreak = new Set<string>();
    /** The last `ad-free-player` of each channel in its current break, kept even while the page does not show it. */
    const adFree = new Map<string, boolean>();
    /** The banner text of the last break event, to show again once the mirror stops. */
    let breakText: string | null = null;

    /** Whether the page follows this event of a break. Keeps `inBreak` and the count of breaks up to date. */
    function follows({ __adswap: type, channel }: WorkerEvent): boolean {
        if (type === 'ad-end') {
            // Taken even if the user has left the channel since: nothing else would take the banner down.
            if (!inBreak.delete(channel)) return false;
            onBreak(channel, false);
            // The banner and the hidden UI are now those of another break, on a channel the page still shows.
            return ![...inBreak].some(showsChannel);
        }
        if (!showsChannel(channel)) return false;
        // Without its `ad-start`, the break started before the user came to the channel.
        if (type === 'ad-start' || !inBreak.has(channel)) {
            inBreak.add(channel);
            // Not a late event: it may come from another player of the channel, once the break is over.
            if (type === 'ad-start') adBreaks++;
            // Joined in the middle: the mirror may have missed, or still hold, what was said of the small player.
            else mirror({ __adswap: 'ad-free-player', channel, available: adFree.get(channel) ?? false });
            onBreak(channel, true);
        }
        return true;
    }

    function onEvent(event: WorkerEvent): void {
        // The worker only sends changes, from "not ad-free" at the start of each break.
        if (event.__adswap === 'ad-free-player') adFree.set(event.channel, event.available);
        if (event.__adswap === 'ad-start' || event.__adswap === 'ad-end') adFree.delete(event.channel);
        if (event.__adswap === 'ad-free-player' || event.__adswap === 'reload-player') {
            if (showsChannel(event.channel)) mirror(event);
            if (event.__adswap === 'reload-player') reload(event);
            return;
        }
        if (!follows(event)) return;
        const small = 'small' in event && event.small === true;
        // The banner, the ad UI and the mirror are the main player's. The start of a break counts whoever starts it.
        if (small && event.__adswap !== 'ad-start') return;
        mirror(event);
        if (!small) {
            breakText = bannerText(event);
            showBanner(breakText);
        }
        const hide = hidesTwitchAdUi(event);
        if (hide !== null) hideTwitchAdUi(hide);
        const hidePreroll = hidesPrerollUi(event);
        if (hidePreroll) log("pre-roll cut short: Twitch's ad UI hidden until the next break");
        if (hidePreroll !== null) hidePrerollUi(hidePreroll);
    }

    function onMirror(on: boolean): void {
        showBanner(on ? PBYP_MIRROR_TEXT : breakText);
    }

    return { onEvent, onMirror, adBreaks: () => adBreaks };
}
