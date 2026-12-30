// Captures the headers the site sends to gql.twitch.tv (integrity, device id, ...)
// so the worker can request backup tokens that Twitch accepts.

import { GQL_HEADER_NAMES, type GqlHeaders } from '../messages.ts';

export function captureGqlHeaders(
    win: Pick<typeof globalThis, 'fetch'>,
    onChange: (headers: GqlHeaders) => void,
    /** `config.sendAuthorization`: the login token is only read when backup requests are to carry it. */
    sendAuthorization = false,
): () => GqlHeaders {
    const captured: GqlHeaders = {};
    const realFetch = win.fetch;

    win.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
        try {
            if (isGqlRequest(input)) {
                const source = init?.headers ?? (input instanceof Request ? input.headers : undefined);
                if (source && updateHeaders(captured, new Headers(source), sendAuthorization)) {
                    onChange({ ...captured });
                }
            }
        } catch {
            // never break the site
        }
        return realFetch.call(this, input, init);
    } as typeof fetch;

    return () => ({ ...captured });
}

/** By host and path: the text `gql.twitch.tv/gql` can also be in the URL of another host. Throws on a bad URL. */
function isGqlRequest(input: RequestInfo | URL): boolean {
    const url = typeof input === 'string' || input instanceof URL ? input : input.url;
    // The base only completes a relative URL: the page is on twitch.tv, over https.
    const { host, pathname } = new URL(url, 'https://www.twitch.tv/');
    return host === 'gql.twitch.tv' && pathname === '/gql';
}

/**
 * Copies the interesting headers into `target`, `Authorization` only with `sendAuthorization`; returns true if anything
 * changed.
 */
export function updateHeaders(target: GqlHeaders, headers: Headers, sendAuthorization = false): boolean {
    let changed = false;
    for (const name of GQL_HEADER_NAMES) {
        if (name === 'Authorization' && !sendAuthorization) continue;
        const value = headers.get(name);
        if (value && target[name] !== value) {
            target[name] = value;
            changed = true;
        }
    }
    return changed;
}
