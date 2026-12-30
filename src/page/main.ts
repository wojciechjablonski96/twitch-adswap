// Entry point of the userscript / uBO scriptlet, running in the page.

import { DEFAULT_CONFIG } from '../config.ts';
import { installAdSwap } from './install.ts';

/** Replaced at build time with the bundled code of src/worker/main.ts. */
declare const __WORKER_CODE__: string;
/** Replaced at build time with the version in package.json. */
declare const __VERSION__: string;

installAdSwap({
    win: globalThis,
    doc: document,
    location,
    storage: () => localStorage,
    workerCode: __WORKER_CODE__,
    version: __VERSION__,
    defaults: DEFAULT_CONFIG,
});
