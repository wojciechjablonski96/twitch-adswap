// Entry point of the userscript / uBO scriptlet, running in the page.

import { captureFlagSet, debugFlagSet, DEFAULT_CONFIG, prerollSwapOn } from '../config.ts';
import { createLogger, guarded, logTime } from '../log.ts';
import type { WorkerEvent } from '../messages.ts';
import { installWorkerHook } from '../worker/hook.ts';
import {
    bannerText,
    createBanner,
    createTwitchAdUiHider,
    hidesPrerollUi,
    hidesTwitchAdUi,
    hideTwitchDisplayAds,
    TWITCH_PREROLL_UI_CSS,
} from './banner.ts';
import { captureGqlHeaders } from './gql-headers.ts';
import { hookPagePlaylists, type PagePlaylists } from './page-playlists.ts';
import { createPbypMirror, PBYP_MIRROR_TEXT } from './pbyp-mirror.ts';
import { createInputLog, handleReloadRequest, namesOtherChannel, type ReloadPage } from './player.ts';
import { hideSeparateVideoAds } from './video-ads.ts';
import { hookWorkerConstructor, type WorkerHook } from './worker-hook.ts';

/** Replaced at build time with the bundled code of src/worker/main.ts. */
declare const __WORKER_CODE__: string;
/** Replaced at build time with the version in package.json. */
declare const __VERSION__: string;

const flags = globalThis as unknown as { __twitchAdSwapInstalled?: boolean };

if (/(^|\.)twitch\.tv$/.test(location.hostname) && !flags.__twitchAdSwapInstalled) {
    flags.__twitchAdSwapInstalled = true;

    const config = {
        ...DEFAULT_CONFIG,
        debug: DEFAULT_CONFIG.debug || debugFlagSet(() => localStorage),
        prerollSwap: DEFAULT_CONFIG.prerollSwap && prerollSwapOn(() => localStorage),
        capture: DEFAULT_CONFIG.capture || captureFlagSet(() => localStorage),
    };
    const log = createLogger('[AdSwap]', config.debug);
    if (config.capture) console.info('[AdSwap]', logTime(), 'capturing playlists around ad breaks in __adswapCapture');
    // Each UI step is guarded: one that fails is left out, and the Worker hook below is still installed.
    const none = () => {};
    const showBanner: (text: string | null) => void = config.showBanner
        ? guarded(log, 'banner', () => createBanner(document), none)
        : none;
    const hideTwitchAdUi = guarded(log, 'ad UI hider', () => createTwitchAdUiHider(document), none);
    const hidePrerollUi = guarded(
        log,
        'pre-roll UI hider',
        () => createTwitchAdUiHider(document, TWITCH_PREROLL_UI_CSS),
        none,
    );
    guarded(log, 'display ads', () => hideTwitchDisplayAds(document), undefined);
    guarded(log, 'separate video ads', () => hideSeparateVideoAds(document, log), undefined);
    const mirrorPbyp = guarded(
        log,
        'picture-by-picture mirror',
        () => createPbypMirror(document, log, (on) => showBanner(on ? PBYP_MIRROR_TEXT : null)),
        none,
    );

    // Tells a pause by the user from a stuck player, which reports itself paused too.
    const inputs = createInputLog();
    guarded(
        log,
        'user input listener',
        () => {
            for (const type of ['pointerdown', 'keydown']) {
                document.addEventListener(type, inputs.record, { capture: true, passive: true });
            }
        },
        undefined,
    );

    // Ad breaks seen, so a check of Twitch's ad UI left over from one break is dropped once the next one starts.
    let adBreaks = 0;

    const reloadPage: ReloadPage = {
        doc: document,
        log,
        href: () => location.href,
        hidden: () => document.hidden,
        userInputs: inputs.times,
        adBreaks: () => adBreaks,
        later: (run, ms) => setTimeout(run, ms),
    };

    let workerHook: WorkerHook | null = null;
    let pagePlaylists: PagePlaylists | null = null;
    const twitchFetch = globalThis.fetch.bind(globalThis);
    const getHeaders = guarded(
        log,
        'GQL header capture',
        () =>
            captureGqlHeaders(globalThis, (headers) => {
                workerHook?.broadcastHeaders(headers);
                pagePlaylists?.sendHeaders(headers);
            }),
        () => ({}),
    );

    const onEvent = (event: WorkerEvent): void => {
        mirrorPbyp(event);
        if (event.__adswap === 'ad-free-player') return;
        if (event.__adswap === 'reload-player') {
            handleReloadRequest(event, reloadPage);
            return;
        }
        if (event.__adswap === 'ad-start') {
            adBreaks++;
            console.info(`[AdSwap v${__VERSION__}]`, logTime(), 'ad detected on', event.channel);
        }
        if (event.__adswap === 'ad-end') console.info('[AdSwap]', logTime(), 'ad break over on', event.channel);
        showBanner(bannerText(event));
        const hide = hidesTwitchAdUi(event);
        if (hide !== null) hideTwitchAdUi(hide);
        const hidePreroll = hidesPrerollUi(event);
        if (hidePreroll) log("pre-roll cut short: Twitch's ad UI hidden until the next break");
        if (hidePreroll !== null) hidePrerollUi(hidePreroll);
    };

    pagePlaylists = guarded(
        log,
        'page playlists',
        () =>
            hookPagePlaylists(globalThis, {
                config,
                install: installWorkerHook,
                twitchFetch,
                getHeaders,
                onEvent,
                showsChannel: (channel) => !namesOtherChannel(channel, location.href),
                log,
            }),
        null,
    );
    workerHook = hookWorkerConstructor(globalThis, {
        config,
        workerCode: __WORKER_CODE__,
        getHeaders,
        log,
        onEvent: pagePlaylists?.workerEvents(onEvent) ?? onEvent,
    });
}
