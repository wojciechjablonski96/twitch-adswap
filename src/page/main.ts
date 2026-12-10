// Entry point of the userscript / uBO scriptlet, running in the page.

import { DEFAULT_CONFIG } from '../config.ts';
import { createLogger } from '../log.ts';
import { bannerText, createBanner } from './banner.ts';
import { captureGqlHeaders } from './gql-headers.ts';
import { reloadPlayer } from './player.ts';
import { hookWorkerConstructor, type WorkerHook } from './worker-hook.ts';

/** Replaced at build time with the bundled code of src/worker/main.ts. */
declare const __WORKER_CODE__: string;

const flags = globalThis as unknown as { __twitchAdSwapInstalled?: boolean };

if (/(^|\.)twitch\.tv$/.test(location.hostname) && !flags.__twitchAdSwapInstalled) {
    flags.__twitchAdSwapInstalled = true;

    const config = DEFAULT_CONFIG;
    const log = createLogger('[AdSwap]', config.debug);
    const showBanner: (text: string | null) => void = config.showBanner ? createBanner(document) : () => {};

    let workerHook: WorkerHook | null = null;
    const getHeaders = captureGqlHeaders(globalThis, (headers) => workerHook?.broadcastHeaders(headers));

    workerHook = hookWorkerConstructor(globalThis, {
        config,
        workerCode: __WORKER_CODE__,
        getHeaders,
        log,
        onEvent(event) {
            if (event.__adswap === 'reload-player') {
                reloadPlayer(document, log);
                return;
            }
            if (event.__adswap === 'ad-start') console.info('[AdSwap] ad detected on', event.channel);
            if (event.__adswap === 'ad-end') console.info('[AdSwap] ad break over on', event.channel);
            showBanner(bannerText(event));
        },
    });
}
