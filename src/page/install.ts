// Installs AdSwap on the Twitch page: the UI steps, the GQL header capture and the Worker hook, wired together. What it
// touches of the page comes as a parameter; main.ts passes the real ones.

import { captureFlagSet, debugFlagSet, prerollSwapOn, type Config } from '../config.ts';
import { createLogger, guarded, logTime } from '../log.ts';
import { installWorkerHook } from '../worker/hook.ts';
import { createBanner, createTwitchAdUiHider, hideTwitchDisplayAds, TWITCH_PREROLL_UI_CSS } from './banner.ts';
import { createPageEvents, type PageEvents } from './events.ts';
import { captureGqlHeaders } from './gql-headers.ts';
import { hookPagePlaylists, type PagePlaylists } from './page-playlists.ts';
import { createPbypMirror } from './pbyp-mirror.ts';
import { createInputLog, handleReloadRequest, listenForInputs, namesOtherChannel, type ReloadPage } from './player.ts';
import { hideSeparateVideoAds } from './video-ads.ts';
import { hookWorkerConstructor, type WorkerHook } from './worker-hook.ts';

export interface InstallDeps {
    /** The page's global object: its `fetch` and `Worker` are replaced, and the installed flag is set on it. */
    win: Pick<typeof globalThis, 'fetch' | 'Worker'> & { __twitchAdSwapInstalled?: boolean };
    doc: Document;
    /** `href` is read at the time it is used: the user moves from channel to channel. */
    location: Pick<Location, 'hostname' | 'href'>;
    /** `localStorage`, behind a function: reading it can throw. */
    storage: () => Pick<Storage, 'getItem'>;
    /** Bundled code of src/worker/main.ts. */
    workerCode: string;
    version: string;
    /** `DEFAULT_CONFIG`, before the `localStorage` flags. */
    defaults: Config;
}

/** Does nothing off `twitch.tv`, or if `win` has AdSwap already. */
export function installAdSwap(deps: InstallDeps): void {
    const { win, doc, location, storage, workerCode, version, defaults } = deps;

    if (/(^|\.)twitch\.tv$/.test(location.hostname) && !win.__twitchAdSwapInstalled) {
        win.__twitchAdSwapInstalled = true;

        const config = {
            ...defaults,
            debug: defaults.debug || debugFlagSet(storage),
            prerollSwap: defaults.prerollSwap && prerollSwapOn(storage),
            capture: defaults.capture || captureFlagSet(storage),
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
            ? guarded(log, 'banner', () => createBanner(doc), none)
            : none;
        const hideTwitchAdUi = guarded(log, 'ad UI hider', () => createTwitchAdUiHider(doc), none);
        const hidePrerollUi = guarded(
            log,
            'pre-roll UI hider',
            () => createTwitchAdUiHider(doc, TWITCH_PREROLL_UI_CSS),
            none,
        );
        guarded(log, 'display ads', () => hideTwitchDisplayAds(doc), undefined);
        guarded(log, 'separate video ads', () => hideSeparateVideoAds(doc, log), undefined);
        const mirrorPbyp = guarded(
            log,
            'picture-by-picture mirror',
            // Only called on an event, by when `pageEvents` exists.
            () => createPbypMirror(doc, log, (on) => pageEvents.onMirror(on)),
            none,
        );

        // Tells a pause by the user from a stuck player, which reports itself paused too.
        const inputs = createInputLog();
        guarded(log, 'user input listener', () => listenForInputs(doc, inputs), undefined);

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
                if (started) console.info(`[AdSwap v${version}]`, logTime(), 'ad detected on', channel);
                else console.info('[AdSwap]', logTime(), 'ad break over on', channel);
            },
        });
        const { onEvent, adBreaks } = pageEvents;
        const reloadPage: ReloadPage = {
            doc,
            log,
            href: () => location.href,
            hidden: () => doc.hidden,
            userInputs: inputs.times,
            adBreaks,
            later: (run, ms) => setTimeout(run, ms),
        };

        let workerHook: WorkerHook | null = null;
        let pagePlaylists: PagePlaylists | null = null;
        const twitchFetch = win.fetch.bind(win);
        const getHeaders = guarded(
            log,
            'GQL header capture',
            () =>
                captureGqlHeaders(
                    win,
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
                hookPagePlaylists(win, {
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
        workerHook = hookWorkerConstructor(win, {
            config,
            workerCode,
            getHeaders,
            log,
            onEvent: pagePlaylists?.workerEvents(onEvent) ?? onEvent,
        });
    }
}
