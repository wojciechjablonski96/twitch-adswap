export interface BackupPlayer {
    playerType: string;
    platform: string;
}

export interface Config {
    /** Public Client-ID of the Twitch website. */
    clientId: string;
    /** Player types tried, in order, to get an ad-free stream. Each `playerType` at most once. */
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
    // 360p-only types come last. Each player type only once: the backups are told apart by it.
    backupPlayers: [
        { playerType: 'site', platform: 'web' },
        { playerType: 'embed', platform: 'web' },
        { playerType: 'popout', platform: 'web' },
        { playerType: 'channel_home_live', platform: 'web' },
        { playerType: 'autoplay', platform: 'android' },
        { playerType: 'picture-by-picture', platform: 'web' },
    ],
    // `EXT-X-CUE-OUT`: the standard HLS tag for the start of an ad break, in case Twitch uses it.
    adMarkers: ['stitched', 'twitch-stitched-ad', 'X-TV-TWITCH-AD', 'EXT-X-CUE-OUT'],
    sendAuthorization: false,
    showBanner: true,
    debug: typeof __DEBUG__ !== 'undefined' && __DEBUG__ === true,
    prerollSwap: true,
    capture: false,
};

/** `localStorage` key that turns on debug logs in any build: `localStorage.adswapDebug = '1'`, then reload. */
export const DEBUG_STORAGE_KEY = 'adswapDebug';

/** `localStorage` key that turns off `prerollSwap`: `localStorage.adswapPrerollSwap = '0'`, then reload. */
export const PREROLL_SWAP_STORAGE_KEY = 'adswapPrerollSwap';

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
    try {
        return storage().getItem(PREROLL_SWAP_STORAGE_KEY) !== '0';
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
