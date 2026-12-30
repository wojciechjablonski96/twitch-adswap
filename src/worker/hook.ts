// Replaces fetch inside the player worker to rewrite playlists that contain ads.

import type { Config } from '../config.ts';
import { createLogger, reportError } from '../log.ts';
import {
    isAdSwapMessage,
    type CaptureMessage,
    type GqlHeaders,
    type HeadersMessage,
    type WorkerEvent,
} from '../messages.ts';
import {
    BACKUP_TIMEOUT_MS,
    BACKUP_WAIT_MS,
    createBackupFinder,
    withTimeout,
    type CleanPlaylist,
    type StreamInfo,
    type Timers,
} from './backup.ts';
import { createPlaylistCapture, type CaptureRecorder } from './capture.ts';
import {
    adRollType,
    adsOver,
    buildAvcMaster,
    createSequenceTrack,
    hasAds,
    hasSegments,
    isHevc,
    lastLiveSegment,
    lastProgramTime,
    parseMasterPlaylist,
    pickVariant,
    removeSideAds,
    renumber,
    stripAds,
    unknownDateRangeClasses,
    type SequenceTrack,
    type Variant,
} from './playlist.ts';

/** The parts of the worker global scope the hook uses. */
export interface WorkerScope {
    fetch: typeof fetch;
    postMessage(message: unknown): void;
    addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
    setTimeout(handler: () => void, timeout: number): unknown;
    clearTimeout(id: unknown): void;
}

// Twitch uses both /api/channel/hls/ and /api/v2/channel/hls/.
const MASTER_PLAYLIST_RE = /usher\.ttvnw\.net\/api\/(?:v2\/)?channel\/hls\/([^/.?]+)\.m3u8/;

/** During an ad break, a player that fetches no media playlist for this long is stuck (it refreshes every ~2 s). */
export const STALL_TIMEOUT_MS = 8000;
/** Reloads attempted for one stall before giving up. */
export const MAX_STALL_RELOADS = 3;
/**
 * How long a player is held on its last live segment (every source has ads, so they are stripped, and no new live
 * segment comes) before it is served the ad instead: a frozen video with a spinner is worse than the ad. Long enough
 * for a backup to become ad-free again in the meantime, as after a short ad.
 */
export const MAX_HOLD_MS = 10_000;
/**
 * During an ad break, ad-free refreshes from other players of the channel (none of whose playlists had ads in this
 * break) end it only after this many in a row: by then the player that had the ads is gone. Longer than the stall
 * watchdog (~2 s a refresh), so a stuck player is reloaded before.
 */
export const BYSTANDER_REFRESHES = 6;
/** Players of a channel kept after they are gone, for their ad-free playlist. */
export const MAX_MASTERS = 4;
/**
 * A player whose media playlist was not asked for this long is gone: its playlists are no longer handled, and a channel
 * left with no player is forgotten.
 */
export const GONE_MS = 30 * 60_000;
/**
 * After an ad break, a player moved to the H.264 variants for it (at most 1080p) is reloaded on the HEVC ones (1440p
 * and up), and a player left on a backup of a lower quality than it asks (e.g. autoplay, 360p at most) is reloaded on
 * the original stream, once this long has passed with no ad. Twitch usually holds pre-rolls back for a while after a
 * mid-roll.
 */
export const HEVC_RESTORE_MS = 2 * 60_000;
/** A break that starts this soon after such a reload is the fresh player's pre-roll: the next wait doubles. */
export const PRE_ROLL_WINDOW_MS = 60_000;
/**
 * While a player is shown a pre-roll whole, the backups are checked this often: with `config.prerollSwap`, to move it
 * to the first one that is ad-free; else, with debug logs on, for the log only. A backup is often ad-free well before
 * the player's own pre-roll is over: Twitch gives the backups shorter pre-rolls.
 */
export const PROBE_MS = 10_000;
/**
 * During a break, once a search for an ad-free source (the backups, then the other players' playlists) found none, a
 * player's refreshes (about one a second while it is held) search again only after this long: else every refresh asks
 * for each backup playlist again, hundreds of requests over a long break that every backup gets ads in.
 */
export const SEARCH_RETRY_MS = 3000;
/**
 * How long after backup sessions were opened on a channel new ones may be asked for, when every kept one has ads
 * (`tryNewSessions`). Not sooner: a new session often gets a pre-roll of its own, and opening many of them seemed to
 * make that more likely.
 */
export const NEW_SESSIONS_MS = 60_000;
/** New sessions are only asked for with this much of the player's wait left: each takes several requests in a row. */
export const MIN_NEW_SESSIONS_WAIT_MS = 2000;
/** Pre-rolls after such reloads before a channel stays where the break left it until the page is reloaded. */
export const MAX_HEVC_RESTORES = 3;
/**
 * A player asked to reload that still fetches the media playlists of the same master this long after is not reloaded
 * (the page skipped it: paused, or the player not found): it is asked again.
 */
export const RELOAD_RETRY_MS = 10_000;
/**
 * Reloads asked for one player (one master playlist) before it is left as it is. An HEVC player asked to move to the
 * H.264 variants has as many in each break.
 */
export const MAX_RELOAD_ASKS = 3;

/** The events that put up a notice only `ad-end` takes down: never sent once the break is over. */
const NOTICES_IN_BREAK: ReadonlySet<WorkerEvent['__adswap']> = new Set(['ad-swapped', 'ad-stripped', 'ad-shown']);

/** The access token in a master playlist URL. Throws if it is not JSON. */
function readToken(url: string): Record<string, unknown> {
    return JSON.parse(new URL(url).searchParams.get('token') ?? '{}') as Record<string, unknown>;
}

/** The player type a master playlist was asked for, or null if its token does not tell. */
function tokenPlayerType(url: string): string | null {
    try {
        const type = readToken(url).player_type;
        return typeof type === 'string' ? type : null;
    } catch {
        return null;
    }
}

/** The token fields of a master playlist URL that tell the player type and the ads, for the debug log. */
function describeToken(url: string): string {
    try {
        const token = readToken(url);
        const keys = Object.keys(token).filter((k) => /player|platform|ad|turbo|sub|partner/i.test(k));
        return JSON.stringify(Object.fromEntries(keys.map((k) => [k, token[k]])));
    } catch {
        return '?';
    }
}

function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

function textResponse(res: Response, text: string): Response {
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(text, { status: res.status, statusText: res.statusText, headers });
}

/**
 * Why the worker asked for a reload of a player: moved to the H.264 variants for a break (`hevc`), its backup lost
 * (`backup-lost`), back on the HEVC variants (`restore-hevc`) or off a lower-quality backup (`leave-backup`) after one.
 */
type ReloadReason = 'hevc' | 'backup-lost' | 'restore-hevc' | 'leave-backup';

/** One master playlist fetch: a player (re)loading the channel. */
interface MasterPlaylist {
    /** Numbers the masters, for the debug log. */
    id: number;
    /** The player type in its token (`picture-by-picture` for the small player), or null if unknown. */
    playerType: string | null;
    variants: Variant[];
    /** Whether its last media playlist had ads (null before the first one). */
    hadAds: boolean | null;
    /** `ChannelState.fetches` at its last media playlist request. */
    lastFetch: number;
    /** What its player was last served, for the debug log. */
    served: string | null;
    /** What its player is being served, for the debug log. */
    serving: string;
    /**
     * The player type of the backup its player plays, if any. It stays on it after the break: going back to the
     * original stream needs a reload, and Twitch gives a freshly loaded player ads again.
     */
    backup: string | null;
    /** The height of the variant of `backup` last served to its player (it can be lower than the one it asks). */
    backupHeight: number;
    /**
     * The other player (of the channel) whose ad-free playlist its player plays, if any. It stays on it, even once
     * that player is gone: an older playlist session stays ad-free while a fresh one gets a pre-roll.
     */
    borrowed: MasterPlaylist | null;
    /**
     * True once `fromAdFreePlayer` gave up its playlist: no answer (a timeout or a network error), or an error answer.
     * It is put back among the channel's players when its own player fetches a playlist again, which shows it is still
     * there.
     */
    unanswered: boolean;
    /** The numbering of the segments served to its player, whatever playlist they come from (`renumber`). */
    sequence: SequenceTrack;
    /**
     * The last live segment served to its player, to never serve it a playlist without segments. Its own: another
     * player's (an earlier load of the channel, maybe minutes old, or another codec) breaks the player ("network
     * error").
     */
    lastLiveSegment: string | null;
    /** `Date.now()` when its player was first held on `lastLiveSegment` (no newer one came), while it is; else null. */
    heldSince: number | null;
    /** Whether the playlist served to its player on the current request was held or ads left in by `strip`. */
    holding: boolean;
    /**
     * Whether its player was served ad segments in the current break ("ads left in"): Twitch then shows its ad UI
     * (the "right after this ad break" banner, the picture-by-picture player). A player shown the ad from its start
     * gets it whole, unchanged until the break ends, as with no blocker: Twitch's ad UI then closes by itself.
     */
    adsShown: boolean;
    /** Whether ads were left in the playlist served to its player on the current request (`now`) and the one before. */
    adsLeftIn: { now: boolean; before: boolean };
    /**
     * Whether those ad segments came after live ones (the ad was left in after `MAX_HOLD_MS`): the player joined the
     * ad late and it is cut short again as soon as a source is ad-free, so Twitch's ad UI stays up until a reload.
     */
    adCut: boolean;
    /** Whether its last media playlist had a `twitch-maf-ad` range (removed), for the debug log. */
    sideAd: boolean;
    /** `ChannelState.adBreak` of the last break in which one of its media playlists had ads. */
    adBreak: number;
    /** `Date.now()` of the last search for an ad-free source, for its player, that found none (`SEARCH_RETRY_MS`). */
    noAdFreeAt: number;
    /** `Date.now()` when the master was registered or its player last asked for a media playlist (`GONE_MS`). */
    seenAt: number;
    /**
     * The last reload asked for its player (`reload`): when, and in which part of the channel's breaks (the break
     * number, and whether it was during or after it). It is asked again while its player still fetches (`RELOAD_RETRY_MS`)
     * in that same part, once a break starts or ends the reason for it may be gone. Null when none is pending.
     */
    reloadAsked: { at: number; adBreak: number; inAd: boolean; reason: ReloadReason } | null;
    /** Reloads asked for its player (`MAX_RELOAD_ASKS`). */
    reloadAsks: number;
    /** `ChannelState.adBreak` of the last break in which its player was asked to reload on the H.264 variants. */
    hevcAskedIn: number;
}

/** Per-channel state that outlives a master playlist, which the player fetches again on every reload. */
interface ChannelState {
    info: StreamInfo;
    /** The master with HEVC variants pointing to H.264 ones (`buildAvcMaster`), if it mixes both. */
    avcMaster: string | null;
    /** Whether master playlist requests are answered with `avcMaster`. */
    useAvcMaster: boolean;
    /** `Date.now()` at the end of the last ad break. */
    breakEndedAt: number;
    /** `Date.now()` of the last reload back on the HEVC variants or off a lower-quality backup. */
    restoredAt: number;
    /** Reloads back on the HEVC variants or off a lower-quality backup that were met by a pre-roll. */
    failedRestores: number;
    /** The player type of the backup spliced in during the current ad break, if any. */
    swappedPlayer: string | null;
    /** `Date.now()` of the last media playlist request. */
    lastFetch: number;
    /** Times the player moved to another channel (its master playlist was loaded). */
    moves: number;
    /** Fires when the player stops fetching media playlists during an ad break. */
    watchdog: unknown;
    /**
     * Media playlist requests of the channel still being answered: a player that waits on one (a slow search for an
     * ad-free source) is not stalled.
     */
    pending: number;
    /** Reloads sent since the last media playlist request. */
    stallReloads: number;
    /**
     * The last master registered when a reload was last asked for, or null if none was since the last ad break
     * ended: a later one is the reloaded player (`isReloaded`).
     */
    reloadedAfter: number | null;
    /** Whether a master of the channel named a player type other than `picture-by-picture`: a main player's. */
    mainTypeSeen: boolean;
    /** Counts ad breaks, to tell the players that had ads in the current one. */
    adBreak: number;
    /** Ad-free refreshes in a row from other players of the channel during the current ad break. */
    bystanderRefreshes: number;
    /** Reloads in a row at the end of a break to clear Twitch's ad UI (`MasterPlaylist.adCut`). */
    adUiReloads: number;
    /** Whether the page was last told (`ad-free-player`) that another player plays an ad-free playlist. */
    adFreePlayer: boolean;
    /** `Date.now()` of the last backup check while a pre-roll is shown whole (`checkDuringPreroll`). */
    probedAt: number;
    /** `Date.now()` when a search last opened backup sessions (`tryNewSessions`). */
    newSessionsAt: number;
    /** `Date.now()` when the current ad break started. */
    breakStartedAt: number;
    /** Media playlist requests of the channel, from all its players: a clock that only runs while they play. */
    fetches: number;
    /** The masters of the channel whose players may still be playing. */
    masters: MasterPlaylist[];
}

/**
 * @param takesOver Whether a master playlist of this channel means the player moved to it, so the breaks of the other
 * channels are over. Always so in a worker, which has one player; on the page, a preview shares the hook.
 */
export function installWorkerHook(
    scope: WorkerScope,
    config: Config,
    takesOver: (channel: string) => boolean = () => true,
): void {
    const realFetch = scope.fetch.bind(scope);
    // A message the page cannot take (the page gone, a value that cannot be cloned) must not break the fetch that
    // sends it: it is dropped.
    const post = (message: unknown) => {
        try {
            scope.postMessage(message);
        } catch {
            // Nothing to report it to: the log goes through here too.
        }
    };
    // The page keeps the worker's debug lines with its own.
    const log = createLogger('[AdSwap/worker]', config.debug, (line) => post({ __adswap: 'log', line }));
    const channels = new Map<string, ChannelState>();
    const masterByMediaUrl = new Map<string, { channel: string; master: MasterPlaylist }>();
    let gqlHeaders: GqlHeaders = {};
    let masterCount = 0;
    // Logged once each, to spot a new kind of ad Twitch might mark with a class of its own.
    const seenClasses = new Set<string>();
    const capture: CaptureRecorder | null = config.capture
        ? createPlaylistCapture((playlist) => post({ __adswap: 'capture', playlist } as CaptureMessage))
        : null;

    const notify = (event: WorkerEvent) => {
        // A search for a backup can answer after its break is over (the player moved to another channel): no `ad-end`
        // would follow to take its notice down.
        const isNotice = NOTICES_IN_BREAK.has(event.__adswap);
        if (isNotice && !channels.get(event.channel)?.info.inAd) return;
        post(event);
    };
    const timers: Timers = {
        setTimeout: (handler, timeout) => scope.setTimeout(handler, timeout),
        clearTimeout: (id) => scope.clearTimeout(id),
    };
    const { findCleanPlaylist, findNewSession, keepBackupPlaylist } = createBackupFinder({
        config,
        fetch: realFetch,
        getHeaders: () => gqlHeaders,
        log,
        ...timers,
    });

    // Registered before Twitch's own listener, so our messages never reach it.
    scope.addEventListener('message', (event) => {
        if (!isAdSwapMessage(event.data)) return;
        event.stopImmediatePropagation();
        if (event.data.__adswap === 'headers') gqlHeaders = (event.data as HeadersMessage).headers;
    });

    function stopWatchdog(state: ChannelState): void {
        if (state.watchdog !== null) scope.clearTimeout(state.watchdog);
        state.watchdog = null;
    }

    /** Forgets the ad break of a channel whose player will not see its end (no reload, no event). */
    function endBreak(state: ChannelState): void {
        stopWatchdog(state);
        state.info.inAd = false;
        state.info.backupVariants.clear();
        state.swappedPlayer = null;
        state.useAvcMaster = false;
        state.reloadedAfter = null;
        state.breakEndedAt = Date.now();
    }

    function armWatchdog(state: ChannelState): void {
        stopWatchdog(state);
        state.watchdog = scope.setTimeout(() => {
            state.watchdog = null;
            if (!state.info.inAd) return;
            // The player is waiting on us: wait again. The answer arms the watchdog afresh.
            if (state.pending > 0) {
                armWatchdog(state);
                return;
            }
            if (state.stallReloads >= MAX_STALL_RELOADS) {
                // Still silent after every reload: the stream most likely ended during the break. End the break, or
                // its banner would stay up over the offline screen.
                log('player still silent after', MAX_STALL_RELOADS, 'reloads (stream offline?): ending the ad break');
                endBreak(state);
                notify({ __adswap: 'ad-end', channel: state.info.channel });
                return;
            }
            // A player stuck on "channel offline" stops fetching playlists, so it would never see the end of the
            // break (and the reload that comes with it): reload it now, and again if it stays silent.
            state.stallReloads++;
            state.reloadedAfter = masterCount;
            log('player stalled during an ad break, reloading it; last fetch', Date.now() - state.lastFetch, 'ms ago');
            notify({ __adswap: 'reload-player', channel: state.info.channel, stalledSince: state.lastFetch });
            armWatchdog(state);
        }, STALL_TIMEOUT_MS);
    }

    function registerMaster(url: string, channel: string, text: string): string {
        // The player moved to this channel: the others are no longer played, so their ad breaks would never see
        // an ad-free playlist again. End them now (no reload: the player is busy with the new channel).
        for (const other of channels.values()) {
            if (other.info.channel === channel || !takesOver(channel)) continue;
            other.moves++;
            stopWatchdog(other);
            if (!other.info.inAd) continue;
            endBreak(other);
            notify({ __adswap: 'ad-end', channel: other.info.channel });
        }
        const previous = channels.get(channel);
        const info: StreamInfo = {
            channel,
            masterUrl: url,
            variants: parseMasterPlaylist(text),
            // A reload or a quality change keeps the backups: a fresh one starts with a pre-roll of its own.
            backupVariants: previous?.info.backupVariants ?? new Map(),
            // A reload in the middle of an ad break must not lose track of it.
            lastGoodPlayer: previous?.info.lastGoodPlayer ?? null,
            inAd: previous?.info.inAd ?? false,
        };
        const state: ChannelState = previous ?? {
            info,
            avcMaster: null,
            useAvcMaster: false,
            breakEndedAt: 0,
            restoredAt: -Infinity,
            failedRestores: 0,
            swappedPlayer: null,
            lastFetch: 0,
            watchdog: null,
            moves: 0,
            pending: 0,
            stallReloads: 0,
            reloadedAfter: null,
            mainTypeSeen: false,
            adBreak: 0,
            bystanderRefreshes: 0,
            adUiReloads: 0,
            adFreePlayer: false,
            probedAt: 0,
            newSessionsAt: -Infinity,
            breakStartedAt: 0,
            fetches: 0,
            masters: [],
        };
        state.info = info;
        // A master with no HEVC variant (the 2-variant one of the small picture-by-picture player Twitch opens just
        // before a mid-roll) has no H.264 copy to offer: keep the one of the main player, or the HEVC guard could not
        // move it to H.264 when it gets a backup during the break.
        const avcMaster = buildAvcMaster(text);
        state.avcMaster = avcMaster ?? state.avcMaster;
        channels.set(channel, state);
        const playerType = tokenPlayerType(url);
        state.mainTypeSeen ||= playerType !== null && playerType !== 'picture-by-picture';
        const master: MasterPlaylist = {
            id: ++masterCount,
            playerType,
            variants: info.variants,
            hadAds: null,
            lastFetch: state.fetches,
            served: null,
            serving: '',
            backup: null,
            backupHeight: 0,
            borrowed: null,
            unanswered: false,
            sequence: createSequenceTrack(),
            lastLiveSegment: null,
            heldSince: null,
            holding: false,
            adsShown: false,
            adsLeftIn: { now: false, before: false },
            adCut: false,
            sideAd: false,
            adBreak: -1,
            noAdFreeAt: -Infinity,
            seenAt: Date.now(),
            reloadAsked: null,
            reloadAsks: 0,
            hevcAskedIn: -1,
        };
        // Players gone with an ad-free playlist are kept, the last `MAX_MASTERS`: their playlist can stand in for a new
        // player's ads. Players still fetching are all kept: one that plays its ads holds the break.
        const spare = new Set(
            state.masters.filter((m) => !isPlaying(state, m) && m.hadAds === false).slice(-MAX_MASTERS),
        );
        state.masters = [...state.masters.filter((m) => isPlaying(state, m) || spare.has(m)), master];
        for (const variant of info.variants) masterByMediaUrl.set(variant.url, { channel, master });
        forgetGone(channel);
        log('stream registered:', channel, info.variants.length, 'variants', `(player #${master.id})`);
        log(`player #${master.id} token:`, describeToken(url));
        // Only the H.264 copy of this very master: another player (the small one) keeps its own token and variants.
        return state.useAvcMaster && avcMaster ? avcMaster : text;
    }

    /**
     * True for the small picture-by-picture player: its token says so, or names no type while the channel has a main
     * player whose token does. With no type known at all, every player passes for the main one.
     */
    function isSmall(state: ChannelState, master: MasterPlaylist): boolean {
        return master.playerType === 'picture-by-picture' || (master.playerType === null && state.mainTypeSeen);
    }

    /** The channel and the player a notice of a break is about. */
    function about(state: ChannelState, master: MasterPlaylist): { channel: string; small?: true } {
        return { channel: state.info.channel, ...(isSmall(state, master) && { small: true as const }) };
    }

    /**
     * Whether a backup `master` moves to becomes the break's one (`swappedPlayer`). Not the small player's while a main
     * one is shown a pre-roll whole: that one only leaves it through `checkDuringPreroll`, as a pre-roll swap.
     */
    function setsBreakBackup(state: ChannelState, master: MasterPlaylist): boolean {
        if (!state.info.inAd) return false;
        if (!isSmall(state, master)) return true;
        return !state.masters.some(
            (m) => !isSmall(state, m) && m.adsShown && !m.adCut && m.adBreak === state.adBreak && isPlaying(state, m),
        );
    }

    /**
     * `stripAds`, but a playlist left without segments keeps the last live one, so the player does not give up. With
     * no live segment to keep (a fresh player whose playlist is all ads, as on a pre-roll), or once the player has had
     * no new live segment for `MAX_HOLD_MS`, the playlist is served as is (`ad-shown`): no source is ad-free, and the
     * ad at least plays, where an empty playlist shows "channel offline" and a held one a frozen video. `ad-stripped`
     * is only sent during a break: after it (a player that stays on its backup, whose own ads are stripped) no `ad-end`
     * would follow to take the notice down.
     */
    function strip(state: ChannelState, master: MasterPlaylist, text: string): string {
        const out = stripAds(text);
        const live = lastLiveSegment(out);
        // The live segments left may all be ones the player already has: Twitch keeps them in the playlist for about
        // 30 s after the ad starts. It is then held just as with none left.
        const hasOld = live !== null && live === master.lastLiveSegment;
        if (hasOld) {
            master.holding = true;
            master.heldSince ??= Date.now();
        }
        if (hasSegments(out) && !(hasOld && Date.now() - master.heldSince! >= MAX_HOLD_MS)) {
            notify({ __adswap: 'ad-stripped', ...about(state, master) });
            master.serving += ' (ads stripped)';
            return out;
        }
        master.holding = true;
        master.heldSince ??= Date.now();
        if (!master.lastLiveSegment || Date.now() - master.heldSince >= MAX_HOLD_MS) {
            // Told to the page each time the ad starts to be left in: the player may have been on a backup in between.
            if (!master.adsShown) master.adCut = master.lastLiveSegment !== null;
            if (!master.adsShown || !master.adsLeftIn.before) {
                log(
                    master.lastLiveSegment
                        ? `player #${master.id}: no ad-free source for ${MAX_HOLD_MS / 1000} s: ad left in`
                        : 'only ads and no live segment to keep: ad left in',
                );
                notify({ __adswap: 'ad-shown', ...about(state, master) });
            }
            master.serving = 'ads left in';
            master.adsShown = true;
            master.adsLeftIn.now = true;
            return text;
        }
        notify({ __adswap: 'ad-stripped', ...about(state, master) });
        master.serving += ' (ads stripped, last live segment kept)';
        return `${out.trimEnd()}\n${master.lastLiveSegment}`;
    }

    /** True when `master` is not the player that has the current ad break (or there is none). */
    function isBystander(state: ChannelState, master: MasterPlaylist): boolean {
        return state.info.inAd && master.adBreak !== state.adBreak;
    }

    /**
     * True for a main player loaded since a reload was asked for (`ChannelState.reloadedAfter`): it took the place of the one
     * with the ads, so its refreshes show it is not stalled even if it has no ad (`isBystander`).
     */
    function isReloaded(state: ChannelState, master: MasterPlaylist): boolean {
        return (
            state.reloadedAfter !== null &&
            master.id > state.reloadedAfter &&
            master.playerType !== null &&
            master.playerType !== 'picture-by-picture'
        );
    }

    /**
     * Forgets the players not seen for `GONE_MS`, and the channels left with none but `current`: without this, every
     * channel and reload of a long session would stay in memory.
     */
    function forgetGone(current: string): void {
        const now = Date.now();
        const gone = (master: MasterPlaylist) => now - master.seenAt >= GONE_MS;
        for (const [url, entry] of masterByMediaUrl) if (gone(entry.master)) masterByMediaUrl.delete(url);
        for (const [name, state] of channels) {
            state.masters = state.masters.filter((m) => !gone(m));
            if (name !== current && state.masters.length === 0) channels.delete(name);
        }
    }

    /** True when the player of `master` fetched a media playlist in the last few of the channel. */
    function isPlaying(state: ChannelState, master: MasterPlaylist): boolean {
        return state.fetches - master.lastFetch < BYSTANDER_REFRESHES;
    }

    /**
     * True when another player of the channel still gets ads in the current break. During some ads Twitch plays the
     * channel in a second, small player that gets ads too, and longer: reloading the main player while the break goes
     * on there gives it the ads again.
     */
    function otherPlayerHasAds(state: ChannelState, master: MasterPlaylist): boolean {
        return state.masters.some(
            (m) => m !== master && m.hadAds === true && m.adBreak === state.adBreak && isPlaying(state, m),
        );
    }

    /**
     * True when a player of the channel was shown an ad cut short (`adCut`) in the current break: `master`, which ends
     * it, or a main player still playing whose own ads were over before those of the small player.
     */
    function wasAdCut(state: ChannelState, master: MasterPlaylist): boolean {
        return (
            master.adCut ||
            state.masters.some(
                (m) =>
                    m.adCut &&
                    m.adBreak === state.adBreak &&
                    m.playerType !== 'picture-by-picture' &&
                    isPlaying(state, m),
            )
        );
    }

    /**
     * During a break, tells the page when the small picture-by-picture player starts or stops playing an ad-free
     * playlist: it can get an ad of its own while the main player plays one. A main player just reloaded, which still
     * counts as playing for a few fetches, must not pass for it: the page would show the small player's ad.
     */
    function reportAdFreePlayer(state: ChannelState): void {
        if (!state.info.inAd) return;
        const available = state.masters.some(
            (m) =>
                m.hadAds === false &&
                (m.playerType === null || m.playerType === 'picture-by-picture') &&
                isPlaying(state, m),
        );
        if (available === state.adFreePlayer) return;
        state.adFreePlayer = available;
        log(available ? 'the small player is ad-free' : 'the small player is not ad-free');
        notify({ __adswap: 'ad-free-player', channel: state.info.channel, available });
    }

    /** Asks for a reload of the player of `master`, whose ads then no longer hold the break. */
    function reload(state: ChannelState, master: MasterPlaylist, reason: ReloadReason): void {
        state.masters = state.masters.filter((m) => m !== master);
        askReload(state, master, reason);
    }

    /** Asks for that reload and keeps `master` among the players of the channel. */
    function askReload(state: ChannelState, master: MasterPlaylist, reason: ReloadReason): void {
        master.reloadAsked = { at: Date.now(), adBreak: state.adBreak, inAd: state.info.inAd, reason };
        master.reloadAsks++;
        state.reloadedAfter = masterCount;
        notify({ __adswap: 'reload-player', channel: state.info.channel });
    }

    /**
     * A player asked to reload `RELOAD_RETRY_MS` ago that still fetches the playlists of the same master was not
     * reloaded (the page skips a paused player, or does not find it): asks again, up to `MAX_RELOAD_ASKS` in all. Not
     * once a break started or ended since, nor once its reason no longer holds (`stillNeeded`). Either way it is still
     * there: it is put back among the channel's players, so that its ads hold the break again.
     */
    function retryReload(
        state: ChannelState,
        master: MasterPlaylist,
        wanted: Variant | undefined,
        wantsHevc: boolean,
    ): void {
        const asked = master.reloadAsked;
        if (asked === null || Date.now() - asked.at < RELOAD_RETRY_MS) return;
        if (!state.masters.includes(master)) state.masters = [...state.masters, master];
        if (
            master.reloadAsks >= MAX_RELOAD_ASKS ||
            asked.adBreak !== state.adBreak ||
            asked.inAd !== state.info.inAd ||
            !stillNeeded(state, master, asked.reason, wanted, wantsHevc)
        ) {
            master.reloadAsked = null;
            return;
        }
        log(`player #${master.id} was not reloaded (${asked.reason}): asking again`);
        askReload(state, master, asked.reason);
    }

    /** True while the reason for a reload of the player of `master` still holds, on its current request. */
    function stillNeeded(
        state: ChannelState,
        master: MasterPlaylist,
        reason: ReloadReason,
        wanted: Variant | undefined,
        wantsHevc: boolean,
    ): boolean {
        switch (reason) {
            case 'hevc':
                return wanted !== undefined && isHevc(wanted.codecs) && state.useAvcMaster;
            case 'backup-lost':
                // Not once it was moved to another backup or another player's playlist.
                return master.backup === null && master.borrowed === null;
            case 'restore-hevc':
                return wantsHevc && !state.useAvcMaster;
            case 'leave-backup':
                return shouldLeaveBackup(master, wanted);
        }
    }

    /**
     * True when the player of a channel moved to the H.264 variants for an ad break should go back to the HEVC ones:
     * it asks for a variant that is HEVC in the original master (`wantsHevc`), and the break has been over for
     * `HEVC_RESTORE_MS`, doubled for each earlier attempt that a pre-roll met.
     */
    function shouldRestoreHevc(state: ChannelState, wantsHevc: boolean): boolean {
        return wantsHevc && state.useAvcMaster && mayRestore(state);
    }

    /**
     * True when a player left on a backup of a lower quality than it asks for (`wanted`) should go back to the
     * original stream, with the same wait as `shouldRestoreHevc`. Called after `ownOrBackup`, so `backupHeight` is the
     * height of the backup variant picked for `wanted`. Not for an HEVC variant: `ownOrBackup` takes the player off its
     * backup with no reload.
     */
    function shouldLeaveBackup(master: MasterPlaylist, wanted: Variant | undefined): boolean {
        return (
            master.backup !== null &&
            wanted !== undefined &&
            !isHevc(wanted.codecs) &&
            master.backupHeight < wanted.height
        );
    }

    /**
     * True once the break has been over for `HEVC_RESTORE_MS`, doubled for each earlier reload a pre-roll met, and no
     * such reload was sent since: the player keeps fetching until it lands.
     */
    function mayRestore(state: ChannelState): boolean {
        return (
            !state.info.inAd &&
            state.restoredAt < state.breakEndedAt &&
            state.failedRestores < MAX_HEVC_RESTORES &&
            Date.now() - state.breakEndedAt >= HEVC_RESTORE_MS * 2 ** state.failedRestores
        );
    }

    /** "<type> <height>p" of the backup served to `master`, for the debug log. */
    function describe(playerType: string, height: number): string {
        return `backup ${playerType} ${height}p`;
    }

    /**
     * The playlist for a player whose own one is ad-free: its backup if it plays one (with the backup's ads stripped),
     * else its own. A backup in an ad, with no new live segment left once stripped, is left for the player's own
     * playlist, with no reload (`renumber` keeps the numbers continuous): holding the player, then showing it the
     * backup's ad, would be worse. A lost backup (`keepBackupPlaylist`) brings it back with a reload. So is any backup
     * once the player asks for an HEVC variant (a quality change): it cannot decode a backup, which is H.264.
     */
    async function ownOrBackup(
        state: ChannelState,
        master: MasterPlaylist,
        wanted: Variant | undefined,
        text: string,
    ): Promise<string> {
        if (wanted && isHevc(wanted.codecs) && (master.backup || master.borrowed)) {
            log(`player #${master.id} asks for HEVC: back on its own playlist`);
            master.borrowed = null;
            master.backup = null;
            return text;
        }
        if (master.borrowed) {
            if (state.info.inAd) return (await fromAdFreePlayer(state, master, wanted)) ?? text;
            // That playlist is the small player's, at its low quality: once the break is over, back to its own.
            log(`player #${master.id} back on its own playlist`);
            master.borrowed = null;
            master.backup = null;
            return text;
        }
        const type = master.backup;
        if (!type) return text;
        const backup = await keepBackupPlaylist(state.info, type, wanted);
        if (backup === null) {
            log('backup lost:', type);
            master.backup = null;
            reload(state, master, 'backup-lost');
            return text;
        }
        if (hasAds(backup.text, config.adMarkers)) {
            const live = lastLiveSegment(stripAds(backup.text));
            if (!adsOver(backup.text) && (live === null || live === master.lastLiveSegment)) {
                log(`player #${master.id}: backup ${type} has ads, back on its own playlist`);
                master.backup = null;
                return text;
            }
        }
        master.backupHeight = backup.height;
        master.serving = `${describe(type, backup.height)} (own playlist ad-free)`;
        return hasAds(backup.text, config.adMarkers) ? strip(state, master, backup.text) : backup.text;
    }

    /**
     * Drops a player whose playlist could not be fetched, until it fetches one itself again. One asked to reload
     * meanwhile is dropped for good: its ads must not hold the break again.
     */
    function giveUp(state: ChannelState, other: MasterPlaylist): void {
        // Only ever set here: a second request that fails, for a player already dropped, must not lose the mark.
        if (other.reloadAsked === null && state.masters.includes(other)) other.unanswered = true;
        state.masters = state.masters.filter((m) => m !== other);
    }

    /**
     * The ad-free playlist of another player of the channel, or null. While the main player gets an ad, Twitch can
     * play the channel in a small picture-by-picture player whose playlist it keeps ad-free, even when every backup
     * player type gets ads (as on the pre-roll of a fresh player). The playlist of a player that is gone (the one
     * before a reload) is ad-free too, as long as it lives. One whose ads are over (`adsOver`) is used without the ad
     * segments Twitch still keeps in it. The one already borrowed comes first, to stay on it. None is asked for once
     * `deadline` (a `Date.now()` time) is past: the borrow is then kept, unless the borrowed one itself failed.
     */
    async function fromAdFreePlayer(
        state: ChannelState,
        master: MasterPlaylist,
        wanted: Variant | undefined,
        deadline = Date.now() + BACKUP_WAIT_MS,
    ): Promise<string | null> {
        const others = state.masters.filter((m) => m !== master && m !== master.borrowed && m.hadAds === false);
        for (const other of master.borrowed ? [master.borrowed, ...others] : others) {
            const variant = pickVariant(other.variants, wanted);
            if (!variant) continue;
            const left = deadline - Date.now();
            if (left <= 0) return null;
            let text: string | null;
            try {
                text = await withTimeout(
                    timers,
                    async (signal) => {
                        const res = await realFetch(variant.url, { signal });
                        return res.ok ? removeSideAds(await res.text()) : null;
                    },
                    Math.min(left, BACKUP_TIMEOUT_MS),
                );
            } catch (err) {
                // Cut short by the deadline, not by its own limit: it may still be there.
                if (left < BACKUP_TIMEOUT_MS && Date.now() >= deadline) return null;
                // No answer in time, or a network error: given up until its own player fetches a playlist again.
                log(`playlist of player #${other.id} not fetched:`, err);
                giveUp(state, other);
                if (other === master.borrowed) master.borrowed = null;
                continue;
            }
            if (text === null) {
                // Its player is gone, or the error is a passing one: its own next fetch tells.
                log(`playlist of player #${other.id} answered with an error`);
                giveUp(state, other);
                if (other === master.borrowed) master.borrowed = null;
                continue;
            }
            // Nothing to play, and no ad marker either. Its player stays: it may just be starting.
            if (!hasSegments(text)) {
                log(`playlist of player #${other.id} has no segment`);
                continue;
            }
            if (hasAds(text, config.adMarkers)) {
                if (!adsOver(text)) continue;
                text = stripAds(text);
            }
            master.borrowed = other;
            master.serving = `playlist of player #${other.id} ${variant.height}p`;
            notify({ __adswap: 'ad-swapped', ...about(state, master), playerType: 'another player' });
            return text;
        }
        master.borrowed = null;
        return null;
    }

    /** Debug only: every 30 s, what each player requested and was served. */
    const traces = new WeakMap<MasterPlaylist, { since: number; count: number }>();
    function traceFetch(master: MasterPlaylist, url: string, out: string): void {
        const now = Date.now();
        const trace = traces.get(master) ?? { since: now, count: 0 };
        traces.set(master, trace);
        trace.count++;
        if (now - trace.since < 30_000) return;
        const height = master.variants.find((v) => v.url === url)?.height;
        const sequence = /#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(out)?.[1];
        log(
            `player #${master.id}: ${trace.count} fetches in ${Math.round((now - trace.since) / 1000)} s,`,
            `asks ${height}p, serving ${master.serving}, sequence ${sequence}`,
        );
        trace.since = now;
        trace.count = 0;
    }

    function logNewClasses(master: MasterPlaylist, text: string): void {
        for (const name of unknownDateRangeClasses(text)) {
            if (seenClasses.has(name)) continue;
            seenClasses.add(name);
            log(`player #${master.id}: unknown DATERANGE class ${name}`);
        }
    }

    async function processMediaPlaylist(
        url: string,
        state: ChannelState,
        master: MasterPlaylist,
        text: string,
        wantsHevc: boolean,
        late: boolean,
    ): Promise<string> {
        const { info } = state;
        master.serving = 'original';
        master.holding = false;
        master.adsLeftIn = { now: false, before: master.adsLeftIn.now };
        // The player waits for this playlist: one limit for all the requests it may take.
        const deadline = Date.now() + BACKUP_WAIT_MS;
        // Where the stream is now: a backup further behind than `MAX_BACKUP_LAG_MS` is not used.
        const liveAt = lastProgramTime(text);
        // Twitch keeps the ads in the playlist for about 30 s after the live is back: its live marker ends them sooner.
        // The playlist is still served as is: `renumber` numbers the ads before the live segments the player has.
        const marked = hasAds(text, config.adMarkers);
        const ads = marked && !adsOver(text);
        if (master.hadAds !== ads) {
            master.hadAds = ads;
            log(
                `player #${master.id}:`,
                ads
                    ? `playlist with ads (${adRollType(text) ?? 'unknown'})`
                    : marked
                      ? 'ads over (live marker), still in the playlist'
                      : 'ad-free playlist',
            );
        }
        const wanted = master.variants.find((v) => v.url === url);
        // Not on a refresh that may end a break, nor on the one that starts it (not counted yet): the reload would only
        // bring a pre-roll.
        if (ads === info.inAd) retryReload(state, master, wanted, wantsHevc);
        if (!ads) {
            // During some ads Twitch plays the channel in a small picture-by-picture player too, ad-free: its
            // refreshes must not end the break of the main player.
            if (isBystander(state, master) && ++state.bystanderRefreshes < BYSTANDER_REFRESHES) {
                return ownOrBackup(state, master, wanted, text);
            }
            // That small player can get ads too, and keep them longer: the break goes on until they are over.
            if (info.inAd && !otherPlayerHasAds(state, master)) {
                log(
                    `break ended by player #${master.id}:`,
                    isBystander(state, master)
                        ? `${BYSTANDER_REFRESHES} ad-free refreshes from players without ads`
                        : 'the player with the ads is ad-free',
                );
                info.inAd = false;
                state.swappedPlayer = null;
                state.reloadedAfter = null;
                state.breakEndedAt = Date.now();
                notify({ __adswap: 'ad-end', channel: info.channel });
                // A player shown an ad that was cut short may stay in Twitch's ad UI: only a reload clears it. The
                // fresh player often gets a pre-roll, shown whole if no backup is ad-free yet, so the page reloads it
                // only if that UI is still up a few seconds later (`ifAdUi`): once in a row only. The master is kept,
                // as its player may go on. A player shown a whole ad needs no reload: it would only bring a pre-roll.
                const adCut = wasAdCut(state, master);
                if (adCut && state.adUiReloads === 0) {
                    log(`a player was shown ads cut short: the page reloads it if Twitch's ad UI stays up`);
                    state.adUiReloads++;
                    notify({ __adswap: 'reload-player', channel: info.channel, ifAdUi: true });
                    return ownOrBackup(state, master, wanted, text);
                }
                if (!adCut) state.adUiReloads = 0;
            }
            // No reload back to the original stream right away: Twitch would give the fresh player ads again. A player
            // on a backup (or on the H.264 variants) stays there, except that one which wants 1440p or more goes back
            // to the HEVC variants after a while. It plays its current stream until the reload lands.
            if (shouldRestoreHevc(state, wantsHevc)) {
                log(`player #${master.id}: no ad for a while, reloading it on the HEVC variants`);
                state.useAvcMaster = false;
                state.restoredAt = Date.now();
                reload(state, master, 'restore-hevc');
                return ownOrBackup(state, master, wanted, text);
            }
            // Checked once the backup variant for this request is known: Twitch's automatic quality can move the
            // player down and back up, and the height served last time is no longer the one it gets now.
            const served = await ownOrBackup(state, master, wanted, text);
            if (shouldLeaveBackup(master, wanted) && mayRestore(state)) {
                log(
                    `player #${master.id}: no ad for a while, reloading it off backup ${master.backup}`,
                    `(${master.backupHeight}p, asks ${wanted?.height}p)`,
                );
                state.restoredAt = Date.now();
                reload(state, master, 'leave-backup');
            }
            return served;
        }

        // Asked for before the player moved to another channel: a break started now would never see its end. The next
        // request, if the player did stay on this channel, starts it.
        if (late && !info.inAd) {
            const other = master.borrowed
                ? await fromAdFreePlayer(state, master, wanted, deadline)
                : await ownOrBackup(state, master, wanted, text);
            return other === null || other === text ? strip(state, master, text) : other;
        }

        if (!info.inAd) {
            info.inAd = true;
            state.adBreak++;
            // The backup playlists are kept from one break to the next: a fresh one starts with a pre-roll of its own,
            // an older one is past it. One that expired fails, and is then requested again.
            state.adFreePlayer = false;
            state.breakStartedAt = Date.now();
            // The backups are checked when the break starts: the first probe comes `PROBE_MS` after.
            state.probedAt = state.breakStartedAt;
            notify({ __adswap: 'ad-start', ...about(state, master) });
            log(`break started by player #${master.id}`);
            // Only the pre-roll of a player reloaded for Twitch's ad UI must not lead to another such reload: the page
            // may not have reloaded it at all.
            if (state.breakStartedAt - state.breakEndedAt >= PRE_ROLL_WINDOW_MS) state.adUiReloads = 0;
            if (Date.now() - state.restoredAt < PRE_ROLL_WINDOW_MS) {
                state.failedRestores++;
                log('pre-roll after the reload for a better quality:', state.failedRestores, 'so far');
            }
        }
        if (master.adBreak !== state.adBreak) {
            master.adsShown = false;
            master.adCut = false;
        }
        master.adBreak = state.adBreak;
        state.bystanderRefreshes = 0;

        // A player shown the ad from its start (a pre-roll with no ad-free source) plays it to the end, as with no
        // blocker, and Twitch's ad UI then closes by itself. Cutting it short (stripping the ad once live segments
        // follow it, a backup, or a reload for HEVC) leaves that UI up until a reload, and a reloaded player gets a
        // pre-roll of its own: the ad would start again.
        //
        // With `config.prerollSwap` (on by default), the player is moved to a backup as soon as one is ad-free, with no
        // reload: the page keeps Twitch's ad UI hidden from then on, until the next break. Not an HEVC player: backups
        // are H.264, and the reload to the H.264 variants would bring a new pre-roll.
        const prerollSwap = config.prerollSwap && !(wanted && isHevc(wanted.codecs));
        if (master.adsShown && !master.adCut && !(prerollSwap && (master.backup ?? state.swappedPlayer))) {
            if (prerollSwap) {
                const clean = await checkDuringPreroll(state, wanted, liveAt, true, deadline);
                if (clean) return swapTo(state, master, clean, true);
            } else if (config.debug) {
                void checkDuringPreroll(state, wanted, liveAt, false, deadline);
            }
            master.serving = 'ads left in';
            master.adsLeftIn.now = true;
            return text;
        }

        // Backups are H.264: an HEVC player cannot decode them, so reload it on the H.264 variants first.
        if (wanted && isHevc(wanted.codecs) && state.avcMaster) {
            // Asked afresh in each break: after one whose reload the page did not carry out, the player still plays HEVC.
            if (!state.useAvcMaster || master.hevcAskedIn !== state.adBreak) {
                log(`player #${master.id} plays HEVC: reloading it on the H.264 variants`);
                state.useAvcMaster = true;
                master.hevcAskedIn = state.adBreak;
                master.reloadAsks = 0;
                reload(state, master, 'hevc');
            }
            // Until the reload lands, splicing H.264 into the HEVC player would turn the video black: strip instead.
            return strip(state, master, text);
        }

        // A player on another player's ad-free playlist stays on it.
        if (master.borrowed) {
            const borrowed = await fromAdFreePlayer(state, master, wanted, deadline);
            if (borrowed !== null) return borrowed;
        }

        // Once a backup is spliced in, stay on it: going back to the original stream in the middle of a break leaves
        // the player stuck on "channel offline". When the backup gets ads of its own, move to another ad-free backup
        // (`renumber` keeps the segment numbers continuous), else to another player's ad-free playlist, else strip
        // them: stripping holds the player on its last live segment, with a spinner, until those ads are over.
        const swapped = master.backup ?? state.swappedPlayer;
        if (swapped) {
            // The break's backup is not yet this player's: half the wait at most, to leave time to search the others.
            const wait = master.backup ? BACKUP_WAIT_MS : BACKUP_WAIT_MS / 2;
            const backup = await keepBackupPlaylist(info, swapped, wanted, wait);
            if (backup !== null) {
                master.backup = swapped;
                master.backupHeight = backup.height;
                master.serving = describe(swapped, backup.height);
                if (setsBreakBackup(state, master)) state.swappedPlayer ??= swapped;
                if (hasAds(backup.text, config.adMarkers)) {
                    return (
                        (await searchAdFree(state, master, wanted, swapped, liveAt, deadline)) ??
                        strip(state, master, backup.text)
                    );
                }
                notify({ __adswap: 'ad-swapped', ...about(state, master), playerType: swapped });
                return backup.text;
            }
            if (master.backup) {
                // The backup is gone: the player must start afresh on the original stream.
                log('backup lost:', swapped);
                master.backup = null;
                if (state.swappedPlayer === swapped) state.swappedPlayer = null;
                reload(state, master, 'backup-lost');
                master.serving = 'original';
                return strip(state, master, text);
            }
            // Not this player's backup: the next refresh goes straight to the search, or it would wait here each time.
            if (state.swappedPlayer === swapped) state.swappedPlayer = null;
        }

        return (await searchAdFree(state, master, wanted, undefined, liveAt, deadline)) ?? strip(state, master, text);
    }

    /**
     * An ad-free backup other than `except` (the player is moved to it), else another player's ad-free playlist, else
     * a new session of a backup, else null. Not searched again within `SEARCH_RETRY_MS` of a search that found none, for
     * that player: null at once. The whole search ends at `deadline` (a `Date.now()` time).
     */
    async function searchAdFree(
        state: ChannelState,
        master: MasterPlaylist,
        wanted: Variant | undefined,
        except: string | undefined,
        liveAt: number | null,
        deadline: number,
    ): Promise<string | null> {
        const left = deadline - Date.now();
        if (left <= 0 || Date.now() - master.noAdFreeAt < SEARCH_RETRY_MS) return null;
        // Sessions this very search opens are new already.
        if (state.info.backupVariants.size === 0) state.newSessionsAt = Date.now();
        const clean = await findCleanPlaylist(state.info, wanted, except, liveAt, left);
        if (clean) return swapTo(state, master, clean);
        const borrowed = await fromAdFreePlayer(state, master, wanted, deadline);
        if (borrowed !== null) return borrowed;
        const fresh = await tryNewSessions(state, wanted, liveAt, deadline);
        if (fresh) return swapTo(state, master, fresh);
        master.noAdFreeAt = Date.now();
        return null;
    }

    /**
     * An ad-free backup on a new playback session, once every kept one has ads: a mid-roll can reach them all, while a
     * new session may have none (as after a reload of the page). Null at once within `NEW_SESSIONS_MS` of the last time,
     * or with less than `MIN_NEW_SESSIONS_WAIT_MS` left before `deadline`: a later search then asks for them.
     */
    async function tryNewSessions(
        state: ChannelState,
        wanted: Variant | undefined,
        liveAt: number | null,
        deadline: number,
    ): Promise<CleanPlaylist | null> {
        const now = Date.now();
        if (deadline - now < MIN_NEW_SESSIONS_WAIT_MS || now - state.newSessionsAt < NEW_SESSIONS_MS) return null;
        state.newSessionsAt = now;
        log('every backup has ads: asking for new sessions');
        const clean = await findNewSession(state.info, wanted, liveAt, deadline - now);
        log(clean ? `new session of backup ${clean.playerType} is ad-free` : 'the new sessions have ads too');
        return clean;
    }

    /**
     * While a pre-roll is shown whole, checks the backups every `PROBE_MS` (else returns null at once) and logs the
     * result. `swap` tells whether an ad-free one is then used, or only logged (a probe, with debug logs on, which is
     * not awaited: the player gets its playlist at once).
     */
    async function checkDuringPreroll(
        state: ChannelState,
        wanted: Variant | undefined,
        liveAt: number | null,
        swap: boolean,
        deadline: number,
    ): Promise<CleanPlaylist | null> {
        const now = Date.now();
        if (now - state.probedAt < PROBE_MS) return null;
        state.probedAt = now;
        const since = `${Math.round((now - state.breakStartedAt) / 1000)} s into the break`;
        const clean =
            (await findCleanPlaylist(state.info, wanted, undefined, liveAt, deadline - now)) ??
            (swap ? await tryNewSessions(state, wanted, liveAt, deadline) : null);
        if (!clean) log(`${swap ? 'pre-roll' : 'probe'}, ${since}: every backup still has ads`);
        else if (swap) log(`pre-roll, ${since}: backup ${clean.playerType} ${clean.height}p is ad-free, moving to it`);
        else
            log(
                `probe, ${since}: backup ${clean.playerType} ${clean.height}p is ad-free, not used (pre-roll shown whole)`,
            );
        return clean;
    }

    /** Puts `master` on the ad-free backup `clean`, which the player then stays on; `preroll` in a pre-roll shown whole. */
    function swapTo(state: ChannelState, master: MasterPlaylist, clean: CleanPlaylist, preroll = false): string {
        // The search can answer once the break is over: the next one does not start on this backup.
        if (setsBreakBackup(state, master)) state.swappedPlayer = clean.playerType;
        master.backup = clean.playerType;
        master.backupHeight = clean.height;
        master.serving = describe(clean.playerType, clean.height);
        notify({
            __adswap: 'ad-swapped',
            ...about(state, master),
            playerType: clean.playerType,
            ...(preroll && { preroll: true as const }),
        });
        return clean.text;
    }

    scope.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        // The H.264 master pads URLs with spaces to keep them unique; fetch drops them, the lookup must too. Only
        // the HEVC variants it points to H.264 ones get them: a padded URL is a player that wants 1440p or more.
        const requested = requestUrl(input);
        const url = requested.trim();

        // Master playlist of a live channel: remember its variants.
        const master = MASTER_PLAYLIST_RE.exec(url);
        if (master) {
            const res = await realFetch(input, init);
            if (!res.ok) return res;
            const raw = await res.text();
            try {
                return textResponse(res, registerMaster(url, master[1]!.toLowerCase(), raw));
            } catch (err) {
                // A bug here must not break the stream: the player gets the original playlist.
                reportError(log, 'master playlist: error', err);
                return textResponse(res, raw);
            }
        }

        // Media playlist of a known stream (refreshed every ~2 seconds).
        const media = masterByMediaUrl.get(url);
        const state = media && channels.get(media.channel);
        if (media && state) {
            const { moves } = state;
            const res = await realFetch(input, init);
            if (!res.ok) return res;
            media.master.lastFetch = ++state.fetches;
            media.master.seenAt = Date.now();
            if (media.master.unanswered) {
                media.master.unanswered = false;
                if (media.master.reloadAsked === null && !state.masters.includes(media.master)) {
                    state.masters = [...state.masters, media.master];
                }
            }
            const raw = await res.text();
            state.pending++;
            try {
                if (config.debug) logNewClasses(media.master, raw);
                capture?.({
                    player: media.master.id,
                    channel: media.channel,
                    url,
                    at: Date.now(),
                    ads: hasAds(raw, config.adMarkers),
                    text: raw,
                });
                // Twitch's side-by-side ad (the stream shrunk into a corner beside an ad) goes, before anything reads the
                // playlist: the stream itself is live, so it is no ad break either.
                const text = removeSideAds(raw);
                const sideAd = text.length !== raw.length;
                if (sideAd && !media.master.sideAd) log(`player #${media.master.id}: side-by-side ad range removed`);
                media.master.sideAd = sideAd;
                let out = text;
                try {
                    out = await processMediaPlaylist(
                        url,
                        state,
                        media.master,
                        text,
                        requested !== url,
                        state.moves !== moves,
                    );
                    if (!media.master.holding) media.master.heldSince = null;
                    reportAdFreePlayer(state);
                } catch (err) {
                    // A bug here must not break the stream: the player gets the original playlist.
                    reportError(log, 'media playlist: error', `player #${media.master.id}`, err);
                }
                out = renumber(out, media.master.sequence);
                if (config.debug) traceFetch(media.master, url, out);
                if (media.master.served !== media.master.serving) {
                    media.master.served = media.master.serving;
                    log(`player #${media.master.id} served:`, media.master.serving);
                }
                media.master.lastLiveSegment = lastLiveSegment(out) ?? media.master.lastLiveSegment;
                // Another player of the channel during the break: it says nothing about the player with the ads (stalled
                // or not), unless it is that player, reloaded.
                if (isBystander(state, media.master) && !isReloaded(state, media.master)) return textResponse(res, out);
                state.lastFetch = Date.now();
                // A reloaded player with no ad leaves the count: one that stops each time is not reloaded for good.
                if (!isBystander(state, media.master)) state.stallReloads = 0;
                if (state.info.inAd) armWatchdog(state);
                else stopWatchdog(state);
                return textResponse(res, out);
            } catch (err) {
                // A bug here must not break the stream: the player gets the original playlist.
                reportError(log, 'media playlist: error', `player #${media.master.id}`, err);
                return textResponse(res, raw);
            } finally {
                state.pending--;
            }
        }

        return realFetch(input, init);
    };
}
