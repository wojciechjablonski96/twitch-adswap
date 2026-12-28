// Finds an ad-free copy of a stream by requesting it as a different player type.

import { type BackupPlayer, type Config, backupName } from '../config.ts';
import type { Logger } from '../log.ts';
import type { GqlHeaders } from '../messages.ts';
import {
    adRollType,
    hasAds,
    hasSegments,
    lastProgramTime,
    parseMasterPlaylist,
    pickVariant,
    removeSideAds,
    type Variant,
} from './playlist.ts';

export interface StreamInfo {
    channel: string;
    /** URL of the original master playlist: backups reuse its path and query with their own token. */
    masterUrl: string;
    variants: Variant[];
    /**
     * Backup master playlists by player type. Kept from one ad break to the next, and when a new master playlist of
     * the same channel is registered; an entry is deleted when its backup fails, and the whole map is cleared when
     * the player moves to another channel in the middle of this channel's ad break.
     */
    backupVariants: Map<string, Variant[]>;
    lastGoodPlayer: string | null;
    inAd: boolean;
}

/** A backup media playlist, and the height of its variant (a backup may not have the quality the player asks). */
export interface BackupPlaylist {
    text: string;
    height: number;
}

export interface CleanPlaylist extends BackupPlaylist {
    playerType: string;
}

/**
 * How far an ad-free backup may be behind the stream the player is on (by `#EXT-X-PROGRAM-DATE-TIME`) and still be
 * used. One further behind would play again what the player has already shown, or make it jump.
 */
export const MAX_BACKUP_LAG_MS = 20_000;

/**
 * How long one backup request (a token, a master or a media playlist, its body included) may take. One that takes
 * longer is aborted and counts as failed, so the next backup is tried: a request that never answers would otherwise
 * hold that backup, and every playlist waiting on it, for good.
 */
export const BACKUP_TIMEOUT_MS = 5_000;

/**
 * How long a player waits, in all, for the backup it is on or for a search among the backups. One backup can take
 * several requests in a row (up to three tokens, a master and a media playlist), each with its own
 * `BACKUP_TIMEOUT_MS`: without this limit, the video could freeze for 20 s or more. When a playlist request needs both
 * (its backup has ads, so the others are searched, then new sessions), the limit is for all of it.
 */
export const BACKUP_WAIT_MS = 8_000;

export interface BackupDeps extends Timers {
    config: Config;
    fetch: typeof fetch;
    getHeaders: () => GqlHeaders;
    log: Logger;
}

interface AccessToken {
    value: string;
    signature: string;
}

interface AccessTokenAnswer {
    data?: { streamPlaybackAccessToken?: Partial<AccessToken> | null };
    errors?: { message?: string }[];
}

const ACCESS_TOKEN_QUERY =
    'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {' +
    '  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) {' +
    '    value    signature   authorization { isForbidden forbiddenReasonCode }   __typename  }' +
    '  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) {' +
    '    value    signature   __typename  }}';

/**
 * Headers of the page's GQL requests that tie a request to the viewer's session. A backup token requested with them
 * looks like one more view of that session, and Twitch gives it a pre-roll of its own: on a pre-roll every backup had
 * ads, while the same backups requested without them were ad-free. They are only sent when Twitch refuses the token
 * without them, for that token.
 */
const SESSION_HEADERS = ['Client-Integrity', 'X-Device-Id', 'Client-Version', 'Client-Session-Id'] as const;

/** 32 random characters of `alphabet`. */
function randomId(alphabet: string): string {
    // Math.random: it only has to differ from the viewer's id, and `crypto` is not in every sandbox the worker runs in.
    return Array.from({ length: 32 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}

/** A random device id, in the form of Twitch's own (32 letters and digits), for signed-out backup tokens. */
export function randomDeviceId(): string {
    return randomId('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
}

/**
 * A random playback session id, in the form of Twitch's own (32 lowercase hex digits): each backup master request gets
 * its own, so that a backup is not tied to the page's playback session.
 */
export function randomPlaySessionId(): string {
    return randomId('0123456789abcdef');
}

/** Timers for `BACKUP_TIMEOUT_MS` and `BACKUP_WAIT_MS`: the worker scope's. */
export interface Timers {
    setTimeout(handler: () => void, timeout: number): unknown;
    clearTimeout(id: unknown): void;
}

/**
 * Runs one request with a signal that aborts it, and rejects once it has taken `ms`, even if `request` ignores the
 * signal. Reading the body belongs in `request`, so a body that stops coming is cut too.
 */
export function withTimeout<T>(
    { setTimeout, clearTimeout }: Timers,
    request: (signal: AbortSignal) => Promise<T>,
    ms = BACKUP_TIMEOUT_MS,
): Promise<T> {
    const controller = new AbortController();
    let timer: unknown;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            const err = new Error(`no answer in ${ms} ms`);
            controller.abort(err);
            reject(err);
        }, ms);
    });
    return Promise.race([request(controller.signal), timeout]).finally(() => clearTimeout(timer));
}

export function createBackupFinder({ config, fetch, getHeaders, log, setTimeout, clearTimeout }: BackupDeps) {
    /** One made-up device for this worker: it is not the viewer's, so its backups are not views of their session. */
    const deviceId = randomDeviceId();

    const timed = <T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> =>
        withTimeout({ setTimeout, clearTimeout }, request);

    /**
     * A backup token requested without the session headers. If Twitch refuses it, it is asked for again as a signed-out
     * viewer on a made-up device, and only then with the session headers.
     */
    async function getAccessToken(channel: string, backup: BackupPlayer): Promise<AccessToken | null> {
        const token =
            (await requestAccessToken(channel, backup, 'none')) ??
            (await requestAccessToken(channel, backup, 'device'));
        if (token || !hasSessionHeaders()) return token;
        log('backup refused without the session headers, asking with them:', backupName(backup));
        return requestAccessToken(channel, backup, 'session');
    }

    function hasSessionHeaders(): boolean {
        const known = getHeaders();
        return SESSION_HEADERS.some((name) => known[name]) || Boolean(config.sendAuthorization && known.Authorization);
    }

    async function requestAccessToken(
        channel: string,
        backup: BackupPlayer,
        identity: 'none' | 'device' | 'session',
    ): Promise<AccessToken | null> {
        // Never "token" in these lines, nor the word for the protocol: the bug report form leaves out the lines with them.
        const refused = (reason: unknown): null => {
            log('backup access refused:', backupName(backup), `(${identity})`, reason);
            return null;
        };
        const headers: Record<string, string> = {
            'Client-ID': config.clientId,
            'Content-Type': 'text/plain;charset=UTF-8',
        };
        if (identity === 'device') headers['X-Device-Id'] = deviceId;
        if (identity === 'session') {
            const known = getHeaders();
            for (const name of SESSION_HEADERS) {
                const value = known[name];
                if (value) headers[name] = value;
            }
            if (config.sendAuthorization && known.Authorization) headers.Authorization = known.Authorization;
        }

        // A request that fails or a reply that is not JSON counts as a refusal, so the next identity is still tried.
        try {
            return await timed(async (signal) => {
                const res = await fetch('https://gql.twitch.tv/gql', {
                    method: 'POST',
                    headers,
                    signal,
                    body: JSON.stringify({
                        operationName: 'PlaybackAccessToken_Template',
                        query: ACCESS_TOKEN_QUERY,
                        variables: {
                            isLive: true,
                            login: channel,
                            isVod: false,
                            vodID: '',
                            playerType: backup.playerType,
                            platform: backup.platform,
                        },
                    }),
                });
                if (!res.ok) return refused(`status ${res.status}`);
                const json = (await res.json()) as AccessTokenAnswer | null;
                const token = json?.data?.streamPlaybackAccessToken;
                if (token?.value && token.signature) return { value: token.value, signature: token.signature };
                return refused(json?.errors?.map((error) => error.message).join(', ') || 'empty answer');
            });
        } catch (err) {
            // The message of a SyntaxError quotes the answer.
            return refused(err instanceof SyntaxError ? 'not JSON' : err);
        }
    }

    /**
     * The variant requests in flight, by player type, kept with the stream's backup cache: a master loaded again (a
     * reload, a quality change) carries that cache over, so its playlists share the requests already started.
     */
    const variantRequests = new WeakMap<Map<string, Variant[]>, Map<string, Promise<Variant[] | null>>>();

    function getBackupVariants(info: StreamInfo, backup: BackupPlayer): Promise<Variant[] | null> {
        const name = backupName(backup);
        const cached = info.backupVariants.get(name);
        if (cached) return Promise.resolve(cached);

        let requests = variantRequests.get(info.backupVariants);
        if (!requests) variantRequests.set(info.backupVariants, (requests = new Map()));
        const inFlight = requests.get(name);
        if (inFlight) return inFlight;
        const request = requestBackupVariants(info, backup).finally(() => requests.delete(name));
        requests.set(name, request);
        return request;
    }

    async function requestBackupVariants(info: StreamInfo, backup: BackupPlayer): Promise<Variant[] | null> {
        const name = backupName(backup);
        const token = await getAccessToken(info.channel, backup);
        if (!token) return null;

        const url = new URL(info.masterUrl);
        url.searchParams.set('sig', token.signature);
        url.searchParams.set('token', token.value);
        if (url.searchParams.has('play_session_id')) url.searchParams.set('play_session_id', randomPlaySessionId());

        const master = await timed(async (signal) => {
            const res = await fetch(url.href, { signal });
            return res.ok ? res.text() : null;
        });
        if (master === null) return null;
        const variants = parseMasterPlaylist(master);
        if (!variants.length) return null;
        info.backupVariants.set(name, variants);
        return variants;
    }

    /**
     * Returns the first ad-free backup media playlist, in order of preference, or null if every backup has ads. The
     * backups are all requested at once: one after the other, four backups with ads took seconds (as on a pre-roll),
     * and the player waits for its playlist all that time. `except` leaves out one player type: the backup a player
     * is on, which got ads of its own. A backup with no answer after `waitMs` counts as failed: the ones that answered
     * are not held back by it.
     */
    async function findCleanPlaylist(
        info: StreamInfo,
        wanted?: Variant,
        except?: string,
        liveAt: number | null = null,
        waitMs = BACKUP_WAIT_MS,
    ): Promise<CleanPlaylist | null> {
        // Prefer the player type that worked last time.
        const order = config.backupPlayers
            .filter((b) => backupName(b) !== except)
            .sort(
                (a, b) => Number(backupName(b) === info.lastGoodPlayer) - Number(backupName(a) === info.lastGoodPlayer),
            );
        const pending = order.map((backup) => fetchBackup(info, backup, wanted));
        let timer: unknown;
        const waitOver = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), waitMs);
        });
        try {
            for (const [i, backup] of order.entries()) {
                // The backup comes first: once the wait is over, one that has answered still wins the race.
                const clean = accept(info, backup, await Promise.race([pending[i]!, waitOver]), liveAt);
                if (clean) return clean;
            }
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * `findCleanPlaylist` with a new playback session for every backup, for when the ones kept all have ads. An ad-free
     * new session takes the place of the one kept for its player type; the others are dropped.
     */
    async function findNewSession(
        info: StreamInfo,
        wanted?: Variant,
        liveAt: number | null = null,
        waitMs = BACKUP_WAIT_MS,
    ): Promise<CleanPlaylist | null> {
        const fresh: StreamInfo = { ...info, backupVariants: new Map() };
        const clean = await findCleanPlaylist(fresh, wanted, undefined, liveAt, waitMs);
        const variants = clean && fresh.backupVariants.get(clean.playerType);
        if (!variants) return null;
        info.backupVariants.set(clean.playerType, variants);
        info.lastGoodPlayer = clean.playerType;
        return clean;
    }

    /**
     * `fetchBackupPlaylist` for the backup a player is on. Tried twice: a first failure drops the backup's variants,
     * maybe of an expired token. Null (the backup is lost) after two failures, or after `waitMs` in all.
     */
    async function keepBackupPlaylist(
        info: StreamInfo,
        playerType: string,
        wanted?: Variant,
        waitMs = BACKUP_WAIT_MS,
    ): Promise<BackupPlaylist | null> {
        const twice = async (signal: AbortSignal) => {
            const first = await fetchBackupPlaylist(info, playerType, wanted);
            return first ?? (signal.aborted ? null : fetchBackupPlaylist(info, playerType, wanted));
        };
        try {
            return await withTimeout({ setTimeout, clearTimeout }, twice, waitMs);
        } catch (err) {
            log('backup given up:', playerType, err);
            return null;
        }
    }

    /**
     * The media playlist of one backup player type, ads or not, or null if it cannot be fetched. Used to stay on the
     * backup that was spliced in: going back to the original stream in the middle of a break stalls the player.
     */
    async function fetchBackupPlaylist(
        info: StreamInfo,
        playerType: string,
        wanted?: Variant,
    ): Promise<BackupPlaylist | null> {
        const backup = config.backupPlayers.find((b) => backupName(b) === playerType);
        const fetched = backup ? await fetchBackup(info, backup, wanted) : null;
        return fetched && { text: fetched.text, height: fetched.variant.height };
    }

    /** The media playlist of one backup player type and its variant, or null. */
    async function fetchBackup(
        info: StreamInfo,
        backup: BackupPlayer,
        wanted?: Variant,
    ): Promise<{ text: string; variant: Variant } | null> {
        const name = backupName(backup);
        try {
            const variants = await getBackupVariants(info, backup);
            const variant = variants && pickVariant(variants, wanted);
            if (!variant) return null;

            const text = await timed(async (signal) => {
                const res = await fetch(variant.url, { signal });
                return res.ok ? res.text() : null;
            });
            // An answer with no segment (an empty body, an error page) has no ad marker either: it is no ad-free stream.
            const empty = text !== null && !hasSegments(text);
            if (empty) log('backup', name, 'has no segment');
            if (text === null || empty) {
                info.backupVariants.delete(name);
                return null;
            }
            return { text: removeSideAds(text), variant };
        } catch (err) {
            // e.g. the media playlist cannot be reached: get fresh variants next time
            info.backupVariants.delete(name);
            log('backup failed:', name, err);
            return null;
        }
    }

    /** The fetched media playlist of one backup player type if it is ad-free, or null. */
    function accept(
        info: StreamInfo,
        backup: BackupPlayer,
        fetched: { text: string; variant: Variant } | null,
        liveAt: number | null,
    ): CleanPlaylist | null {
        const name = backupName(backup);
        if (!fetched || hasAds(fetched.text, config.adMarkers)) {
            log('backup', name, fetched ? `has ads (${adRollType(fetched.text) ?? 'unknown'})` : 'failed');
            return null;
        }
        const { text, variant } = fetched;
        const backupAt = lastProgramTime(text);
        if (liveAt !== null && backupAt !== null && liveAt - backupAt > MAX_BACKUP_LAG_MS) {
            log('backup', name, `is ${Math.round((liveAt - backupAt) / 1000)} s behind the stream`);
            return null;
        }
        if (info.lastGoodPlayer !== name) {
            log('ad-free backup:', name, `${variant.height}p`);
        }
        info.lastGoodPlayer = name;
        return { text, height: variant.height, playerType: name };
    }

    return { findCleanPlaylist, findNewSession, fetchBackupPlaylist, keepBackupPlaylist };
}
