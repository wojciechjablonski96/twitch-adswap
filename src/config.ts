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
};

/** `localStorage` key that turns on debug logs in any build: `localStorage.adswapDebug = '1'`, then reload. */
export const DEBUG_STORAGE_KEY = 'adswapDebug';

/** Whether `storage` has the debug flag set to '1'. A storage that cannot be read (blocked, sandboxed) counts as off. */
export function debugFlagSet(storage: () => Pick<Storage, 'getItem'>): boolean {
    try {
        return storage().getItem(DEBUG_STORAGE_KEY) === '1';
    } catch {
        return false;
    }
}
