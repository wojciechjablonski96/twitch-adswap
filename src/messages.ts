// Messages exchanged between the page and the hooked player worker.

/** Global the worker reads its configuration from. */
export const CONFIG_GLOBAL = '__ADSWAP_CONFIG__';

export const GQL_HEADER_NAMES = [
    'Client-Integrity',
    'X-Device-Id',
    'Client-Version',
    'Client-Session-Id',
    'Authorization',
] as const;

export type GqlHeaderName = (typeof GQL_HEADER_NAMES)[number];
export type GqlHeaders = Partial<Record<GqlHeaderName, string>>;

/** Page → worker */
export interface HeadersMessage {
    __adswap: 'headers';
    headers: GqlHeaders;
}

/** Worker → page */
export type WorkerEvent =
    | { __adswap: 'ad-start'; channel: string }
    | { __adswap: 'ad-swapped'; channel: string; playerType: string }
    | { __adswap: 'ad-stripped'; channel: string }
    | { __adswap: 'ad-end'; channel: string };

export function isAdSwapMessage(data: unknown): data is { __adswap: string } {
    return typeof data === 'object' && data !== null && typeof (data as { __adswap?: unknown }).__adswap === 'string';
}
