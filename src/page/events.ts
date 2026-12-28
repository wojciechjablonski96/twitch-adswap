// What the page does with the events of the workers (and of the hook on the page): one banner, one set of ad UI hiders
// and one mirror, whatever the number of players on the page.

import type { Logger } from '../log.ts';
import type { WorkerEvent } from '../messages.ts';
import { bannerText, hidesPrerollUi, hidesTwitchAdUi } from './banner.ts';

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
    /** Ad breaks seen, so a check of Twitch's ad UI left over from one break is dropped once the next one starts. */
    adBreaks: () => number;
}

export function createPageEvents(deps: PageEventsDeps): PageEvents {
    const { log, showsChannel, mirror, reload, showBanner, hideTwitchAdUi, hidePrerollUi, onBreak } = deps;
    let adBreaks = 0;
    /** Channels in a break the page was told of while it could show them. */
    const inBreak = new Set<string>();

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
            onBreak(channel, true);
        }
        return true;
    }

    function onEvent(event: WorkerEvent): void {
        if (event.__adswap === 'ad-free-player' || event.__adswap === 'reload-player') {
            if (showsChannel(event.channel)) mirror(event);
            if (event.__adswap === 'reload-player') reload(event);
            return;
        }
        if (!follows(event)) return;
        mirror(event);
        showBanner(bannerText(event));
        const hide = hidesTwitchAdUi(event);
        if (hide !== null) hideTwitchAdUi(hide);
        const hidePreroll = hidesPrerollUi(event);
        if (hidePreroll) log("pre-roll cut short: Twitch's ad UI hidden until the next break");
        if (hidePreroll !== null) hidePrerollUi(hidePreroll);
    }

    return { onEvent, adBreaks: () => adBreaks };
}
