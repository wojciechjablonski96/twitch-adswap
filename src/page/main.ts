// Entry point of the userscript / uBO scriptlet, running in the page.

import { captureFlagSet, debugFlagSet, DEFAULT_CONFIG, prerollSwapOn } from '../config.ts';
import { createLogger, guarded, logTime } from '../log.ts';
import { installWorkerHook } from '../worker/hook.ts';
import { createBanner, createTwitchAdUiHider, hideTwitchDisplayAds, TWITCH_PREROLL_UI_CSS } from './banner.ts';
import { createPageEvents, type PageEvents } from './events.ts';
import { captureGqlHeaders } from './gql-headers.ts';
import { hookPagePlaylists, type PagePlaylists } from './page-playlists.ts';
import { createPbypMirror } from './pbyp-mirror.ts';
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
    if (config.capture)
        console.info(
            '[AdSwap]',
            logTime(),
            'capturing playlists around ad breaks in __adswapCapture (signed URLs: do not share it publicly)',
        );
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
        // Only called on an event, by when `pageEvents` exists.
        () => createPbypMirror(document, log, (on) => pageEvents.onMirror(on)),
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

    const showsChannel = (channel: string) => !namesOtherChannel(channel, location.href);
    const pageEvents: PageEvents = createPageEvents({
        log,
        showsChannel,
        mirror: mirrorPbyp,
        reload: (event) => handleReloadRequest(event, reloadPage),
        showBanner,
        hideTwitchAdUi,
        hidePrerollUi,
        onBreak: (channel, started) => {
            if (started) console.info(`[AdSwap v${__VERSION__}]`, logTime(), 'ad detected on', channel);
            else console.info('[AdSwap]', logTime(), 'ad break over on', channel);
        },
    });
    const { onEvent, adBreaks } = pageEvents;
    const reloadPage: ReloadPage = {
        doc: document,
        log,
        href: () => location.href,
        hidden: () => document.hidden,
        userInputs: inputs.times,
        adBreaks,
        later: (run, ms) => setTimeout(run, ms),
    };

    let workerHook: WorkerHook | null = null;
    let pagePlaylists: PagePlaylists | null = null;
    const twitchFetch = globalThis.fetch.bind(globalThis);
    const getHeaders = guarded(
        log,
        'GQL header capture',
        () =>
            captureGqlHeaders(
                globalThis,
                (headers) => {
                    workerHook?.broadcastHeaders(headers);
                    pagePlaylists?.sendHeaders(headers);
                },
                config.sendAuthorization,
            ),
        () => ({}),
    );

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
                showsChannel,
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
