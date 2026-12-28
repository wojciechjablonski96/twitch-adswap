// Replaces window.Worker: when Twitch creates its player worker (a blob: URL on
// twitch.tv), read its source and run our worker code in front of it.

import type { Config } from '../config.ts';
import { logTime, recordLogLine, reportError, type Logger } from '../log.ts';
import {
    CONFIG_GLOBAL,
    isAdSwapMessage,
    isWorkerEvent,
    type GqlHeaders,
    type HeadersMessage,
    type WorkerEvent,
} from '../messages.ts';
import { isCapturedPlaylist, recordCapture } from './capture.ts';

/** How long the patched worker's blob URL stays alive: the browser has read the script long before. */
export const WORKER_BLOB_TTL_MS = 10_000;

export interface WorkerHookOptions {
    config: Config;
    /** Bundled code of src/worker/main.ts. */
    workerCode: string;
    getHeaders: () => GqlHeaders;
    onEvent: (event: WorkerEvent) => void;
    log: Logger;
    /** Runs `run` after `ms` milliseconds. Defaults to `setTimeout`; tests pass a fake. */
    later?: (run: () => void, ms: number) => void;
}

export interface WorkerHook {
    broadcastHeaders(headers: GqlHeaders): void;
}

export function isTwitchWorkerUrl(url: string): boolean {
    try {
        // A blob URL has an empty hostname: the creator's origin is in `origin`.
        return url.startsWith('blob:') && /(^|\.)twitch\.tv$/.test(new URL(new URL(url).origin).hostname);
    } catch {
        return false;
    }
}

export function buildWorkerSource(config: Config, workerCode: string, originalSource: string): string {
    return `globalThis.${CONFIG_GLOBAL} = ${JSON.stringify(config)};\n${workerCode}\n${originalSource}`;
}

function readBlobSync(url: string): string {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, false);
    // The blob has no type: Firefox would parse it as XML and report an error in the console.
    xhr.overrideMimeType('text/plain; charset=utf-8');
    xhr.send();
    return xhr.responseText;
}

/**
 * Handles one message of the worker's hook: a debug log line or a captured playlist is recorded on the page, and an
 * event is returned for the caller to pass on. Null for any other message.
 */
export function takeWorkerMessage(data: unknown): WorkerEvent | null {
    if (!isAdSwapMessage(data)) return null;
    const { line, playlist } = data as { line?: unknown; playlist?: unknown };
    if (data.__adswap === 'log' && typeof line === 'string') recordLogLine(line);
    if (data.__adswap === 'capture' && isCapturedPlaylist(playlist)) recordCapture(playlist);
    return isWorkerEvent(data) ? data : null;
}

export function hookWorkerConstructor(win: Pick<typeof globalThis, 'Worker'>, options: WorkerHookOptions): WorkerHook {
    const { config, workerCode, getHeaders, onEvent, log } = options;
    const later = options.later ?? ((run: () => void, ms: number) => void setTimeout(run, ms));
    const RealWorker = win.Worker;
    const hooked = new Set<AdSwapWorker>();

    const headersMessage = (headers: GqlHeaders): HeadersMessage => ({ __adswap: 'headers', headers });

    /** Hands an event to the page. An error there is logged: it must never reach Twitch's worker code. */
    function emit(event: WorkerEvent): void {
        try {
            onEvent(event);
        } catch (err) {
            reportError(log, 'could not handle a worker event:', event.__adswap, err);
        }
    }

    /** Returns the URL of a patched copy of Twitch's player worker, or null to leave it alone. */
    function patchedWorkerUrl(scriptURL: string | URL): string | null {
        const url = String(scriptURL);
        if (!isTwitchWorkerUrl(url)) return null;
        try {
            const source = buildWorkerSource(config, workerCode, readBlobSync(url));
            return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        } catch (err) {
            console.warn('[AdSwap]', logTime(), 'could not read the player worker, starting it unfiltered', err);
            return null;
        }
    }

    class AdSwapWorker extends RealWorker {
        /** Channels with an ad break in progress, ended for the page if the worker goes away mid-break. */
        readonly #inAd = new Set<string>();

        constructor(scriptURL: string | URL, workerOptions?: WorkerOptions) {
            const patched = patchedWorkerUrl(scriptURL);
            super(patched ?? scriptURL, workerOptions);
            if (!patched) return;

            hooked.add(this);
            // Registered before Twitch's own listener, so our messages never reach it.
            this.addEventListener('message', (event) => {
                if (!isAdSwapMessage(event.data)) return;
                event.stopImmediatePropagation();
                const taken = takeWorkerMessage(event.data);
                if (!taken) return;
                if (taken.__adswap === 'ad-end') this.#inAd.delete(taken.channel);
                else if (taken.__adswap !== 'reload-player' && taken.__adswap !== 'ad-free-player') {
                    this.#inAd.add(taken.channel);
                }
                emit(taken);
            });
            const headers = getHeaders();
            if (Object.keys(headers).length) this.postMessage(headersMessage(headers));
            log('player worker hooked');
            // Freed later, not now: the browser may still be reading the script.
            later(() => {
                try {
                    URL.revokeObjectURL(patched);
                } catch (err) {
                    log('could not free the patched worker blob:', err);
                }
            }, WORKER_BLOB_TTL_MS);
        }

        /** Whether a live patched worker still has a break in progress on this channel. */
        static #inBreak(channel: string): boolean {
            for (const worker of hooked) if (worker.#inAd.has(channel)) return true;
            return false;
        }

        override terminate(): void {
            hooked.delete(this);
            super.terminate();
            for (const channel of this.#inAd) {
                // On a player reload the new worker starts before the old one goes: its break is still on.
                if (!AdSwapWorker.#inBreak(channel)) emit({ __adswap: 'ad-end', channel });
            }
            this.#inAd.clear();
        }
    }

    // Twitch (or other extensions) must not be able to restore the original Worker. When another script locked
    // `Worker` first, it is left alone: the page goes on, without filtering.
    try {
        Object.defineProperty(win, 'Worker', {
            configurable: false,
            get: () => AdSwapWorker,
            set: () => {},
        });
    } catch (err) {
        try {
            win.Worker = AdSwapWorker;
        } catch {
            // Read-only: the check below reports it.
        }
        if (win.Worker !== AdSwapWorker) {
            console.warn('[AdSwap]', logTime(), 'could not replace Worker: ads are not filtered', err);
        }
    }

    return {
        broadcastHeaders(headers) {
            for (const worker of hooked) {
                try {
                    worker.postMessage(headersMessage(headers));
                } catch {
                    hooked.delete(worker);
                }
            }
        },
    };
}
