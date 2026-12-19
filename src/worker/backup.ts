// Finds an ad-free copy of a stream by requesting it as a different player type.

import { type BackupPlayer, type Config, backupName } from '../config.ts';
import type { Logger } from '../log.ts';
import type { GqlHeaders } from '../messages.ts';
import { hasAds, parseMasterPlaylist, pickVariant, removeSideAds, type Variant } from './playlist.ts';

export interface StreamInfo {
    channel: string;
    /** URL of the original master playlist: backups reuse its path and query with their own token. */
    masterUrl: string;
    variants: Variant[];
    /**
     * Backup master playlists by player type. Kept from one ad break to the next; an entry is deleted when its
     * backup fails, and the whole map is cleared when a master playlist of another channel is registered.
     */
    backupVariants: Map<string, Variant[]>;
    lastGoodPlayer: string | null;
    inAd: boolean;
    /** When the backups were last asked for as new viewers (`config.freshViewers`), by `Date.now()`; -Infinity if never. */
    freshViewersAt: number;
}

/** A backup media playlist, and the height of its variant (a backup may not have the quality the player asks). */
export interface BackupPlaylist {
    text: string;
    height: number;
}

export interface CleanPlaylist extends BackupPlaylist {
    playerType: string;
}

export interface BackupDeps {
    config: Config;
    fetch: typeof fetch;
    getHeaders: () => GqlHeaders;
    log: Logger;
}

interface AccessToken {
    value: string;
    signature: string;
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

/**
 * With `config.freshViewers`, when every backup has ads, they are asked for again as new viewers at most this often: a
 * token, a master and a media playlist each, while the player waits for its playlist.
 */
export const FRESH_VIEWER_MS = 10_000;

/** A backup media playlist as fetched, with its variant and the master playlist's variants it was picked from. */
interface FetchedBackup {
    text: string;
    variant: Variant;
    variants: Variant[];
}

/** A random device id, in the form of Twitch's own (32 letters and digits), for signed-out backup tokens. */
export function randomDeviceId(): string {
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    // Math.random: it only has to differ from the viewer's id, and `crypto` is not in every sandbox the worker runs in.
    return Array.from({ length: 32 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}

export function createBackupFinder({ config, fetch, getHeaders, log }: BackupDeps) {
    /** One made-up device for this worker: it is not the viewer's, so its backups are not views of their session. */
    const deviceId = randomDeviceId();

    /**
     * A backup token requested without the session headers. If Twitch refuses it, it is asked for again as a signed-out
     * viewer on a made-up device, and only then with the session headers.
     */
    async function getAccessToken(channel: string, backup: BackupPlayer): Promise<AccessToken | null> {
        const token =
            (await requestAccessToken(channel, backup, 'none')) ??
            (await requestAccessToken(channel, backup, 'device'));
        if (token || !hasSessionHeaders()) return token;
        log('backup token refused without the session headers, asking with them:', backupName(backup));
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
        device = deviceId,
    ): Promise<AccessToken | null> {
        const headers: Record<string, string> = {
            'Client-ID': config.clientId,
            'Content-Type': 'text/plain;charset=UTF-8',
        };
        if (identity === 'device') headers['X-Device-Id'] = device;
        if (identity === 'session') {
            const known = getHeaders();
            for (const name of SESSION_HEADERS) {
                const value = known[name];
                if (value) headers[name] = value;
            }
            if (config.sendAuthorization && known.Authorization) headers.Authorization = known.Authorization;
        }

        const res = await fetch('https://gql.twitch.tv/gql', {
            method: 'POST',
            headers,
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
        if (!res.ok) return null;
        const json = (await res.json()) as { data?: { streamPlaybackAccessToken?: Partial<AccessToken> | null } };
        const token = json.data?.streamPlaybackAccessToken;
        return token?.value && token.signature ? { value: token.value, signature: token.signature } : null;
    }

    /**
     * The master playlist's variants of one backup: kept from the last time, else asked for. With `newDevice`, always
     * asked for, as a new signed-out viewer on that made-up device, and not kept: `accept` keeps them if ad-free.
     */
    async function getBackupVariants(
        info: StreamInfo,
        backup: BackupPlayer,
        newDevice?: string,
    ): Promise<Variant[] | null> {
        const name = backupName(backup);
        const cached = newDevice ? undefined : info.backupVariants.get(name);
        if (cached) return cached;

        const token = newDevice
            ? await requestAccessToken(info.channel, backup, 'device', newDevice)
            : await getAccessToken(info.channel, backup);
        if (!token) return null;

        const url = new URL(info.masterUrl);
        url.searchParams.set('sig', token.signature);
        url.searchParams.set('token', token.value);

        const res = await fetch(url.href);
        if (!res.ok) return null;
        const variants = parseMasterPlaylist(await res.text());
        if (!variants.length) return null;
        if (!newDevice) info.backupVariants.set(name, variants);
        return variants;
    }

    /**
     * Returns the first ad-free backup media playlist, in order of preference, or null if every backup has ads. The
     * backups are all requested at once: one after the other, four backups with ads took seconds (as on a pre-roll),
     * and the player waits for its playlist all that time. `except` leaves out one player type: the backup a player
     * is on, which got ads of its own.
     */
    async function findCleanPlaylist(
        info: StreamInfo,
        wanted?: Variant,
        except?: string,
    ): Promise<CleanPlaylist | null> {
        // Prefer the player type that worked last time.
        const order = config.backupPlayers
            .filter((b) => backupName(b) !== except)
            .sort(
                (a, b) => Number(backupName(b) === info.lastGoodPlayer) - Number(backupName(a) === info.lastGoodPlayer),
            );
        const pending = order.map((backup) => fetchBackup(info, backup, wanted));
        const withAds: BackupPlayer[] = config.backupPlayers.filter((b) => backupName(b) === except);
        for (const [i, backup] of order.entries()) {
            const fetched = await pending[i]!;
            const clean = accept(info, backup, fetched);
            if (clean) return clean;
            if (fetched) withAds.push(backup);
        }
        return config.freshViewers ? findCleanAsNewViewers(info, withAds, wanted) : null;
    }

    /**
     * Experimental (`config.freshViewers`). The backups in `backups` all have ads: their tokens are kept for the whole
     * session, so each is the same viewer, still in its ad. Asks them again as new signed-out viewers, each on a new
     * made-up device, and returns the first that is ad-free. At most every `FRESH_VIEWER_MS`. The new viewer of a
     * backup is kept only if ad-free: one that has ads may be in a pre-roll longer than the break of the old one.
     */
    async function findCleanAsNewViewers(
        info: StreamInfo,
        backups: BackupPlayer[],
        wanted?: Variant,
    ): Promise<CleanPlaylist | null> {
        const now = Date.now();
        if (!backups.length || now - info.freshViewersAt < FRESH_VIEWER_MS) return null;
        info.freshViewersAt = now;
        const pending = backups.map((backup) => fetchBackup(info, backup, wanted, randomDeviceId()));
        for (const [i, backup] of backups.entries()) {
            const fetched = await pending[i]!;
            if (!fetched || hasAds(fetched.text, config.adMarkers)) continue;
            log('backup', backupName(backup), 'is ad-free as a new viewer');
            info.backupVariants.set(backupName(backup), fetched.variants);
            return accept(info, backup, fetched);
        }
        log('every backup still has ads as a new viewer');
        return null;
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

    /** The media playlist of one backup player type and its variant, or null. `newDevice` as in `getBackupVariants`. */
    async function fetchBackup(
        info: StreamInfo,
        backup: BackupPlayer,
        wanted?: Variant,
        newDevice?: string,
    ): Promise<FetchedBackup | null> {
        const name = backupName(backup);
        try {
            const variants = await getBackupVariants(info, backup, newDevice);
            const variant = variants && pickVariant(variants, wanted);
            if (!variant) return null;

            const res = await fetch(variant.url);
            if (!res.ok) {
                if (!newDevice) info.backupVariants.delete(name);
                return null;
            }
            return { text: removeSideAds(await res.text()), variant, variants };
        } catch (err) {
            // e.g. the media playlist cannot be reached: get fresh variants next time
            if (!newDevice) info.backupVariants.delete(name);
            log('backup failed:', name, err);
            return null;
        }
    }

    /** The fetched media playlist of one backup player type if it is ad-free, or null. */
    function accept(info: StreamInfo, backup: BackupPlayer, fetched: FetchedBackup | null): CleanPlaylist | null {
        const name = backupName(backup);
        if (!fetched || hasAds(fetched.text, config.adMarkers)) {
            log('backup', name, fetched ? 'has ads' : 'failed');
            return null;
        }
        const { text, variant } = fetched;
        if (info.lastGoodPlayer !== name) {
            log('ad-free backup:', name, `${variant.height}p`);
        }
        info.lastGoodPlayer = name;
        return { text, height: variant.height, playerType: name };
    }

    return { findCleanPlaylist, fetchBackupPlaylist };
}
