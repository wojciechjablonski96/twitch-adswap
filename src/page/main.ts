// Entry point of the userscript / uBO scriptlet, running in the page.

import { captureFlagSet, debugFlagSet, DEFAULT_CONFIG, freshViewersOn, prerollSwapOn } from '../config.ts';
import { createLogger, logTime } from '../log.ts';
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
import { createPbypMirror, PBYP_MIRROR_TEXT } from './pbyp-mirror.ts';
import { AD_UI_CHECK_MS, reloadIfAdUiUp, reloadPlayer, shouldRecoverStall } from './player.ts';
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
        freshViewers: DEFAULT_CONFIG.freshViewers && freshViewersOn(() => localStorage),
        capture: DEFAULT_CONFIG.capture || captureFlagSet(() => localStorage),
    };
    const log = createLogger('[AdSwap]', config.debug);
    if (config.capture) console.info('[AdSwap]', logTime(), 'capturing playlists around ad breaks in __adswapCapture');
    const showBanner: (text: string | null) => void = config.showBanner ? createBanner(document) : () => {};
    const hideTwitchAdUi = createTwitchAdUiHider(document);
    const hidePrerollUi = createTwitchAdUiHider(document, TWITCH_PREROLL_UI_CSS);
    hideTwitchDisplayAds(document);
    hideSeparateVideoAds(document, log);
    const mirrorPbyp = createPbypMirror(document, log, (on) => showBanner(on ? PBYP_MIRROR_TEXT : null));

    // Tells a pause by the user from a stuck player, which reports itself paused too.
    let lastUserInput = Number.NEGATIVE_INFINITY;
    const onUserInput = () => (lastUserInput = Date.now());
    for (const type of ['pointerdown', 'keydown']) {
        document.addEventListener(type, onUserInput, { capture: true, passive: true });
    }

    // Ad breaks seen, so a check of Twitch's ad UI left over from one break is dropped once the next one starts.
    let adBreaks = 0;

    let workerHook: WorkerHook | null = null;
    const getHeaders = captureGqlHeaders(globalThis, (headers) => workerHook?.broadcastHeaders(headers));

    workerHook = hookWorkerConstructor(globalThis, {
        config,
        workerCode: __WORKER_CODE__,
        getHeaders,
        log,
        onEvent(event) {
            mirrorPbyp(event);
            if (event.__adswap === 'ad-free-player') return;
            if (event.__adswap === 'reload-player') {
                if (event.ifAdUi) {
                    const breakAtRequest = adBreaks;
                    setTimeout(() => {
                        if (adBreaks === breakAtRequest) reloadIfAdUiUp(document, log);
                    }, AD_UI_CHECK_MS);
                } else if (event.stalledSince === undefined) reloadPlayer(document, log);
                else if (
                    shouldRecoverStall(event.channel, event.stalledSince, location.href, lastUserInput, document.hidden)
                ) {
                    reloadPlayer(document, log, { force: true });
                } else log('stalled player left alone (paused by the user, background tab, or another channel)');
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
        },
    });
}
