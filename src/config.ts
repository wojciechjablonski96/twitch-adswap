export interface BackupPlayer {
    playerType: string;
    platform: string;
}

export interface Config {
    /** Public Client-ID of the Twitch website. */
    clientId: string;
    /** Player types tried, in order, to get an ad-free stream. */
    backupPlayers: BackupPlayer[];
    /** Markers that identify a stitched ad in a playlist. */
    adMarkers: string[];
    /** If true, backup requests also send your OAuth token (usually better left off). */
    sendAuthorization: boolean;
    /** Show a small notice on the player during an ad break. */
    showBanner: boolean;
    /** Write detailed logs to the console. */
    debug: boolean;
    /**
     * Experimental: during a pre-roll shown whole (no ad-free source when it started), move the player to a backup as
     * soon as one is ad-free, and keep Twitch's ad UI hidden. Off by default.
     */
    prerollSwap: boolean;
}

/** Replaced at build time: true in `npm run dev` builds. */
declare const __DEBUG__: boolean | undefined;

export const DEFAULT_CONFIG: Config = {
    clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
    backupPlayers: [
        { playerType: 'embed', platform: 'web' },
        { playerType: 'popout', platform: 'web' },
        { playerType: 'autoplay', platform: 'android' },
        { playerType: 'picture-by-picture', platform: 'web' },
    ],
    adMarkers: ['stitched', 'twitch-stitched-ad', 'X-TV-TWITCH-AD'],
    sendAuthorization: false,
    showBanner: true,
    debug: typeof __DEBUG__ !== 'undefined' && __DEBUG__ === true,
    prerollSwap: false,
};

/** `localStorage` key that turns on debug logs in any build: `localStorage.adswapDebug = '1'`, then reload. */
export const DEBUG_STORAGE_KEY = 'adswapDebug';

/** `localStorage` key that turns on `prerollSwap`: `localStorage.adswapPrerollSwap = '1'`, then reload. */
export const PREROLL_SWAP_STORAGE_KEY = 'adswapPrerollSwap';

/** Whether `storage` has `key` set to '1'. A storage that cannot be read (blocked, sandboxed) counts as off. */
export function storageFlagSet(storage: () => Pick<Storage, 'getItem'>, key: string): boolean {
    try {
        return storage().getItem(key) === '1';
    } catch {
        return false;
    }
}

/** Whether `storage` has the debug flag set to '1'. */
export function debugFlagSet(storage: () => Pick<Storage, 'getItem'>): boolean {
    return storageFlagSet(storage, DEBUG_STORAGE_KEY);
}
