// Checks, with no browser, that Twitch still answers the requests the worker makes the way the worker expects:
// access tokens for the site and for every backup player type, master and media playlists, and ad markers.
// Run by the scheduled Canary workflow, so a change on Twitch's side shows as a failed run.

import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { DEFAULT_CONFIG, type Config, backupName } from '../src/config.ts';
import { createBackupFinder, type StreamInfo } from '../src/worker/backup.ts';
import { hasAds, parseMasterPlaylist } from '../src/worker/playlist.ts';

/** The player type and platform of the twitch.tv player itself: the stream ads are stitched into. */
export const SITE_PLAYER = { playerType: 'site', platform: 'web' } as const;

/** How many of the top live channels are tried before giving up. */
export const MAX_CHANNELS = 3;

/** How many channels `checkIvsRoute` asks for: Twitch refuses a query with more aliases. */
export const MAX_IVS_CHANNELS = 15;

const TOP_STREAMS_QUERY = 'query { streams(first: 15) { edges { node { broadcaster { login } } } } }';

export type Level = 'ok' | 'warn' | 'fail';

export interface Check {
    level: Level;
    message: string;
}

export interface CanaryDeps {
    fetch: typeof globalThis.fetch;
    config?: Config;
    /** Channels to check instead of the top live ones. */
    channels?: string[];
}

/** The master playlist URL the site requests (the worker replaces its token and signature). */
export function masterUrl(channel: string): string {
    return (
        `https://usher.ttvnw.net/api/channel/hls/${channel}.m3u8` +
        '?allow_source=true&fast_bread=true&player_backend=mediaplayer&playlist_include_framerate=true' +
        '&supported_codecs=avc1&sig=&token='
    );
}

/** Logins of the top live channels, from the public GQL API. */
export async function topChannels(fetch: typeof globalThis.fetch, clientId: string): Promise<string[]> {
    const res = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: { 'Client-ID': clientId, 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ query: TOP_STREAMS_QUERY }),
    });
    if (!res.ok) throw new Error(`top streams query answered ${res.status}`);
    const json = (await res.json()) as {
        data?: { streams?: { edges?: { node?: { broadcaster?: { login?: string } | null } }[] } };
    };
    return (json.data?.streams?.edges ?? []).flatMap((e) => e.node?.broadcaster?.login ?? []);
}

/** `#EXTINF` lines of a media playlist, and how many of them are titled `live` (ad segments are not). */
export function segments(text: string): { total: number; live: number } {
    const lines = text.split('\n').filter((l) => l.startsWith('#EXTINF'));
    return { total: lines.length, live: lines.filter((l) => l.includes(',live')).length };
}

/**
 * Checks one channel. Returns null if its site stream cannot be fetched (it may have gone offline): what the worker's
 * code logged is then in `errors`.
 */
export async function checkChannel(
    channel: string,
    fetch: typeof globalThis.fetch,
    config: Config,
    errors: string[] = [],
): Promise<Check[] | null> {
    const players = [SITE_PLAYER, ...config.backupPlayers];
    const finder = createBackupFinder({
        config: { ...config, backupPlayers: players },
        fetch,
        getHeaders: () => ({}),
        log: (...args) => errors.push(args.map(String).join(' ')),
        setTimeout: (handler, timeout) => setTimeout(handler, timeout),
        clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    });
    const info: StreamInfo = {
        channel,
        masterUrl: masterUrl(channel),
        variants: [],
        backupVariants: new Map(),
        lastGoodPlayer: null,
        inAd: false,
    };
    const fetched = await Promise.all(players.map((p) => finder.fetchBackupPlaylist(info, backupName(p))));
    const site = fetched[0];
    if (!site) return null;

    const checks: Check[] = [];
    const add = (level: Level, message: string) => checks.push({ level, message });

    const siteVariants = info.backupVariants.get(SITE_PLAYER.playerType) ?? [];
    add(
        siteVariants.every((v) => v.height > 0) ? 'ok' : 'fail',
        `${channel}: site master playlist has ${siteVariants.length} variants (${siteVariants.map((v) => v.height).join(', ')}p)`,
    );

    const cleanBackups: string[] = [];
    for (const [i, player] of players.entries()) {
        const playlist = fetched[i];
        const name = `${channel} ${player.playerType}/${player.platform}`;
        if (!playlist) {
            add('fail', `${name}: no media playlist (token, master or media request failed, or no segment in it)`);
            continue;
        }
        const ads = hasAds(playlist.text, config.adMarkers);
        const { total, live } = segments(playlist.text);
        // Segments not titled `live` are ads: the markers must see them, or the worker lets them through; and
        // stripping ads keeps only `live` segments, so a format change there would empty every playlist.
        if (live < total && !ads) {
            add('fail', `${name}: ${total - live} of ${total} segments are not titled live, but no ad marker matches`);
            continue;
        }
        if (player !== SITE_PLAYER && !ads) cleanBackups.push(player.playerType);
        add('ok', `${name}: ${playlist.height}p, ${total} segments, ${ads ? 'ads' : 'no ads'}`);
    }

    if (!hasAds(site.text, config.adMarkers)) {
        add('warn', `${channel}: the site stream has no ad right now: ad detection was not exercised`);
    } else if (cleanBackups.length === 0) {
        add('warn', `${channel}: the site stream has ads and no backup is ad-free: the ad would be left in`);
    } else {
        add('ok', `${channel}: the site stream has ads; ad-free backups: ${cleanBackups.join(', ')}`);
    }
    return [...checks, ...asWarnings(channel, errors)];
}

function asWarnings(channel: string, errors: readonly string[]): Check[] {
    return errors.map((error) => ({ level: 'warn', message: `${channel}: ${error}` }));
}

/** Runs `checkChannel` on `channels` in turn, until one can be played. */
async function checkStreams(
    fetch: typeof globalThis.fetch,
    config: Config,
    channels: readonly string[],
): Promise<Check[]> {
    const tried = channels.slice(0, MAX_CHANNELS);
    const warnings: Check[] = [];
    for (const channel of tried) {
        const errors: string[] = [];
        const checks = await checkChannel(channel, fetch, config, errors);
        if (checks) return checks;
        warnings.push(...asWarnings(channel, errors));
    }
    const message = `no site stream could be fetched (tried: ${tried.join(', ') || 'no live channel'})`;
    return [{ level: 'fail', message }, ...warnings];
}

/**
 * Runs every check, on `channels` or on the top live ones. They are listed once for all the checks, with a second try:
 * a passing error is no change on Twitch's side.
 */
export async function runCanary({ fetch, config = DEFAULT_CONFIG, channels }: CanaryDeps): Promise<Check[]> {
    const list = () => topChannels(fetch, config.clientId);
    let candidates: string[];
    try {
        candidates = channels ?? (await list().catch(list));
    } catch (err) {
        const failed: Check = { level: 'fail', message: `cannot list live channels: ${String(err)}` };
        return [failed, ...(await checkIvsRoute(fetch, config.clientId, []))];
    }
    const checks = await checkStreams(fetch, config, candidates);
    return [...checks, ...(await checkIvsRoute(fetch, config.clientId, candidates))];
}

/**
 * Whether Twitch gives any of `channels` a playlist on its new playback route (its flag `web-ivs-playback`). The server
 * chooses the address of that playlist, and the worker only knows usher's: AdSwap would most likely not see it. A failure,
 * and not a warning, because only a failed run sends an email.
 */
export async function checkIvsRoute(
    fetch: typeof globalThis.fetch,
    clientId: string,
    logins: readonly string[],
): Promise<Check[]> {
    const channels = logins.slice(0, MAX_IVS_CHANNELS);
    const fields = channels.map(
        (login, i) =>
            `c${i}: streamPlaybackAccessToken(channelName: ${JSON.stringify(login)}, params: ` +
            '{ platform: "web", playerBackend: "mediaplayer", playerType: "site" }) { ivsPlayback { playbackURL } }',
    );
    try {
        if (channels.length === 0) throw new Error('no live channel listed');
        const res = await fetch('https://gql.twitch.tv/gql', {
            method: 'POST',
            headers: { 'Client-ID': clientId, 'Content-Type': 'text/plain;charset=UTF-8' },
            body: JSON.stringify({ query: `query { ${fields.join(' ')} }` }),
        });
        if (!res.ok) throw new Error(`the query answered ${res.status}`);
        const json = (await res.json()) as {
            data?: Record<string, { ivsPlayback?: { playbackURL?: string } | null } | null> | null;
            errors?: { message?: string }[];
        };
        const tokens = channels.map((_, i) => json.data?.[`c${i}`]);
        const answered = tokens.filter((token) => token?.ivsPlayback !== undefined).length;
        if (answered === 0) throw new Error(json.errors?.[0]?.message ?? 'no channel answered');
        // The address carries a token: only its host is shown.
        const on = tokens.flatMap((token, i) => {
            const address = token?.ivsPlayback?.playbackURL;
            return address ? `${channels[i]} (${new URL(address).hostname})` : [];
        });
        if (on.length === 0) return [{ level: 'ok', message: `new playback route: off on ${answered} channels` }];
        return [
            {
                level: 'fail',
                message: `new playback route: on for ${on.join(', ')}. AdSwap does not filter its playlists`,
            },
        ];
    } catch (err) {
        return [{ level: 'warn', message: `new playback route: could not be checked: ${String(err)}` }];
    }
}

/** The checks as a Markdown list, for the job summary. */
export function report(checks: readonly Check[]): string {
    const icon: Record<Level, string> = { ok: '✅', warn: '⚠️', fail: '❌' };
    return ['## Twitch canary', '', ...checks.map((c) => `- ${icon[c.level]} ${c.message}`), ''].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const args = process.argv.slice(2);
    const checks = await runCanary({ fetch, channels: args.length ? args : undefined });
    const text = report(checks);
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text);
    if (checks.some((c) => c.level === 'fail')) process.exitCode = 1;
}
