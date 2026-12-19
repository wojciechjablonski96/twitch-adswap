export interface BackupPlayer {
    playerType: string;
    platform: string;
    /** How the backup is told apart in the cache, the logs and the banner, when its player type is used twice. */
    name?: string;
}

/** The name a backup is told apart by: its `name`, or else its player type. */
export function backupName(backup: BackupPlayer): string {
    return backup.name ?? backup.playerType;
}

export interface Config {
    /** Public Client-ID of the Twitch website. */
    clientId: string;
    /** Player types tried, in order, to get an ad-free stream. Each name (`backupName`) at most once. */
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
     * During a pre-roll shown whole (no ad-free source when it started), move the player to a backup as soon as one is
     * ad-free, and keep Twitch's ad UI hidden. On by default.
     */
    prerollSwap: boolean;
    /**
     * Experimental. When every backup has ads, ask their tokens again as new signed-out viewers (a new made-up device
     * each), at most every `FRESH_VIEWER_MS`, and use the first one that is ad-free. On by default.
     */
    freshViewers: boolean;
    /**
     * Keep a copy of the player's media playlists around each ad break, for test fixtures: on the page in
     * `globalThis.__adswapCapture`. Off by default.
     */
    capture: boolean;
}

/** Replaced at build time: true in `npm run dev` builds. */
declare const __DEBUG__: boolean | undefined;

export const DEFAULT_CONFIG: Config = {
    clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
    // Backup tokens are asked for signed out: `site` is then a new anonymous viewer of the site's own player. The two
    // 360p-only types come last. Each name only once: the backups are told apart by it. `site` on platform `ios` is
    // the site's player as Twitch's iOS app asks for it (as AdGuard Extra asks every backup): another anonymous viewer
    // of the source quality, kept if logs show it ad-free when `site` is not.
    backupPlayers: [
        { playerType: 'site', platform: 'web' },
        { playerType: 'site', platform: 'ios', name: 'site-ios' },
        { playerType: 'embed', platform: 'web' },
        { playerType: 'popout', platform: 'web' },
        { playerType: 'autoplay', platform: 'android' },
        { playerType: 'picture-by-picture', platform: 'web' },
    ],
    adMarkers: ['stitched', 'twitch-stitched-ad', 'X-TV-TWITCH-AD'],
    sendAuthorization: false,
    showBanner: true,
    debug: typeof __DEBUG__ !== 'undefined' && __DEBUG__ === true,
    prerollSwap: true,
    freshViewers: true,
    capture: false,
};

/** `localStorage` key that turns on debug logs in any build: `localStorage.adswapDebug = '1'`, then reload. */
export const DEBUG_STORAGE_KEY = 'adswapDebug';

/** `localStorage` key that turns off `prerollSwap`: `localStorage.adswapPrerollSwap = '0'`, then reload. */
export const PREROLL_SWAP_STORAGE_KEY = 'adswapPrerollSwap';

/** `localStorage` key that turns off `freshViewers`: `localStorage.adswapFreshViewers = '0'`, then reload. */
export const FRESH_VIEWERS_STORAGE_KEY = 'adswapFreshViewers';

/** `localStorage` key that turns on `capture`: `localStorage.adswapCapture = '1'`, then reload. */
export const CAPTURE_STORAGE_KEY = 'adswapCapture';

/** Whether `storage` has `key` set to '1'. A storage that cannot be read (blocked, sandboxed) counts as off. */
export function storageFlagSet(storage: () => Pick<Storage, 'getItem'>, key: string): boolean {
    try {
        return storage().getItem(key) === '1';
    } catch {
        return false;
    }
}

/**
 * Whether `prerollSwap` stays on: unless `storage` has it set to '0'. A storage that cannot be read counts as not set.
 */
export function prerollSwapOn(storage: () => Pick<Storage, 'getItem'>): boolean {
    return storageFlagNotOff(storage, PREROLL_SWAP_STORAGE_KEY);
}

/** Whether `freshViewers` stays on: unless `storage` has it set to '0'. A storage that cannot be read counts as not set. */
export function freshViewersOn(storage: () => Pick<Storage, 'getItem'>): boolean {
    return storageFlagNotOff(storage, FRESH_VIEWERS_STORAGE_KEY);
}

/** Whether `storage` does not have `key` set to '0'. A storage that cannot be read counts as not set. */
function storageFlagNotOff(storage: () => Pick<Storage, 'getItem'>, key: string): boolean {
    try {
        return storage().getItem(key) !== '0';
    } catch {
        return true;
    }
}

/** Whether `storage` has the debug flag set to '1'. */
export function debugFlagSet(storage: () => Pick<Storage, 'getItem'>): boolean {
    return storageFlagSet(storage, DEBUG_STORAGE_KEY);
}

/** Whether `storage` has the capture flag set to '1'. */
export function captureFlagSet(storage: () => Pick<Storage, 'getItem'>): boolean {
    return storageFlagSet(storage, CAPTURE_STORAGE_KEY);
}
