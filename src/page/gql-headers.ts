// Captures the headers the site sends to gql.twitch.tv (integrity, device id, ...)
// so the worker can request backup tokens that Twitch accepts.

import { GQL_HEADER_NAMES, type GqlHeaders } from '../messages.ts';

export function captureGqlHeaders(
    win: Pick<typeof globalThis, 'fetch'>,
    onChange: (headers: GqlHeaders) => void,
): () => GqlHeaders {
    const captured: GqlHeaders = {};
    const realFetch = win.fetch;

    win.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
        try {
            if (requestUrl(input).includes('gql.twitch.tv/gql')) {
                const source = init?.headers ?? (input instanceof Request ? input.headers : undefined);
                if (source && updateHeaders(captured, new Headers(source))) onChange({ ...captured });
            }
        } catch {
            // never break the site
        }
        return realFetch.call(this, input, init);
    } as typeof fetch;

    return () => ({ ...captured });
}

function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

/** Copies the interesting headers into `target`; returns true if anything changed. */
export function updateHeaders(target: GqlHeaders, headers: Headers): boolean {
    let changed = false;
    for (const name of GQL_HEADER_NAMES) {
        const value = headers.get(name);
        if (value && target[name] !== value) {
            target[name] = value;
            changed = true;
        }
    }
    return changed;
}
