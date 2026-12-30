# src/worker

## Overview

Code that runs inside Twitch's player Web Worker. It replaces the worker's `fetch` so that HLS media playlists
containing stitched ads are swapped for an ad-free playlist from a backup player type. When no backup is clean, a
player gets the ad-free playlist of another player of the channel (`fromAdFreePlayer`), else the ad segments are
stripped and the player is held on its last live segment, and after `MAX_HOLD_MS` (or at once for a fresh player, such
as a pre-roll) the ad is left in. The page side ([`../page/README.md`](../page/README.md)) prepends this bundle to Twitch's worker
source and sets the configuration global before it runs.

## Interface

- `main.ts`: worker entry point. Reads `globalThis[CONFIG_GLOBAL]` (`__ADSWAP_CONFIG__`) and calls `installWorkerHook`
  only if a config is present. Bundled by `scripts/build.ts` into the `__WORKER_CODE__` string.
- `hook.ts`:
  - `interface WorkerScope { fetch; postMessage(message); addEventListener('message', listener); setTimeout; clearTimeout }`: the subset of the
    worker global scope the hook uses (tests pass a fake).
  - Exported timing constants (described under Invariants): `STALL_TIMEOUT_MS` (8 s), `MAX_STALL_RELOADS` (3),
    `MAX_HOLD_MS` (10 s), `BYSTANDER_REFRESHES` (6), `MAX_MASTERS` (4), `GONE_MS` (30 min), `HEVC_RESTORE_MS`
    (2 min), `PRE_ROLL_WINDOW_MS` (60 s), `PROBE_MS` (10 s), `SEARCH_RETRY_MS` (3 s), `NEW_SESSIONS_MS` (60 s),
    `MAX_HEVC_RESTORES` (3), `RELOAD_RETRY_MS` (10 s), `MAX_RELOAD_ASKS` (3), `MIN_NEW_SESSIONS_WAIT_MS` (2 s).
  - `installWorkerHook(scope: WorkerScope, config: Config, takesOver = () => true): void`: replaces `scope.fetch`, registers a `message`
    listener for page messages, and posts `WorkerEvent`s to the page.
- `backup.ts`:
  - `interface StreamInfo { channel; masterUrl; variants; backupVariants; lastGoodPlayer; inAd }`: per-stream state.
    `masterUrl` is the original master playlist URL; each backup usher request reuses it (same path, so the same API
    version, and same query) with `sig` and `token` replaced by the backup token.
  - `interface BackupPlaylist { text; height }`: a backup media playlist and the height of the variant picked.
  - `interface CleanPlaylist extends BackupPlaylist { playerType }`.
  - `MAX_BACKUP_LAG_MS` (20 s): how far an ad-free backup may be behind the stream and still be used.
  - `BACKUP_TIMEOUT_MS` (5 s): how long one backup request (token, master or media playlist, body included) may take.
  - `BACKUP_WAIT_MS` (8 s): how long a player waits, in all, for the backup it is on or for a search among the backups.
  - `interface Timers { setTimeout; clearTimeout }`.
  - `withTimeout(timers, request: (signal) => Promise<T>, ms = BACKUP_TIMEOUT_MS): Promise<T>`: runs `request` with a
    signal that aborts it, and rejects with `no answer in <ms> ms` once it has taken `ms`, even if `request` ignores the
    signal.
  - `interface BackupDeps extends Timers { config; fetch; getHeaders; log }`: the timers are the worker scope's (the
    canary passes the global ones).
  - `randomDeviceId(): string`: 32 random letters and digits, the form of Twitch's own device ids.
  - `randomPlaySessionId(): string`: 32 random lowercase hex digits, the form of Twitch's own `play_session_id`.
  - `createBackupFinder(deps: BackupDeps)`: returns `{ findCleanPlaylist, findNewSession, fetchBackupPlaylist, keepBackupPlaylist }`:
    `findCleanPlaylist(info: StreamInfo, wanted?: Variant, except?: string, liveAt?: number | null, waitMs = BACKUP_WAIT_MS): Promise<CleanPlaylist | null>` (`liveAt`: the time of the stream the player is on, see Invariants; `except`
    leaves out one player type: the backup a player is on, which got ads of its own), and
    `fetchBackupPlaylist(info, playerType, wanted?): Promise<BackupPlaylist | null>` (`{ text, height }`: the media
    playlist, without its `twitch-maf-ad` ranges, and the height of the variant picked), of one configured backup player type whether it has ads or not (null if it cannot be fetched, has no segment, or the type is not configured).
    `findNewSession(info, wanted?, liveAt?, waitMs?)` is `findCleanPlaylist` with a new session (token and master) for every
    backup: an ad-free one replaces the session kept in `backupVariants` for its type, the others are dropped.
    `keepBackupPlaylist` takes and returns the same as `fetchBackupPlaylist`: it tries `fetchBackupPlaylist` twice, for `BACKUP_WAIT_MS` in all.
    [`../../scripts/canary.ts`](../../scripts/canary.ts) is a second user of `createBackupFinder`.
- `capture.ts`: `createPlaylistCapture(send): CaptureRecorder`, for `config.capture`. The recorder takes every
  `CapturedPlaylist` of a player and sends on each one with ads, the last `CAPTURE_BEFORE` (3) ad-free ones before it
  and the first `CAPTURE_AFTER` (5) ad-free ones after it, per player, up to `MAX_CAPTURED` (120) in all.
- `playlist.ts` (pure HLS helpers, no I/O):
  - `interface Variant { url; height; frameRate; codecs }`: `codecs` is the `CODECS` attribute (empty if absent).
  - `parseAttributes(line: string): Record<string, string>`: parses a tag attribute list, including quoted values.
  - `parseMasterPlaylist(text: string): Variant[]`: one `Variant` per `#EXT-X-STREAM-INF` line followed by a URL line.
  - `isHevc(codecs: string): boolean`: true if any codec in the list starts with `hev1` or `hvc1`.
  - `buildAvcMaster(text: string): string | null`: null unless the master has both HEVC and H.264 (`avc1`) variants.
    Otherwise a copy in which each HEVC `#EXT-X-STREAM-INF` gets the `CODECS` of the H.264 variant closest in pixel
    area (ties go to the earlier one), and its URL line becomes that variant's URL followed by `index + 1` spaces, so
    every URL line stays unique.
  - `hasAds(text: string, markers: readonly string[]): boolean`.
  - `adRollType(text: string): string | null`: the `X-TV-TWITCH-AD-ROLL-TYPE` (`PREROLL`, `MIDROLL`) of the last
    `twitch-stitched-ad` range, for the debug log.
  - `KNOWN_DATERANGE_CLASSES`: the `#EXT-X-DATERANGE` classes Twitch is known to use (`twitch-stitched-ad`,
    `twitch-session`, `twitch-stream-source`, `twitch-ad-quartile`, `twitch-assignment`, `twitch-maf-ad`,
    `twitch-trigger`, `timestamp`), and `unknownDateRangeClasses(text: string): string[]`: the other `CLASS` values of the
    playlist, each once.
  - `SIDE_AD_CLASS` (`twitch-maf-ad`) and `removeSideAds(text: string): string`: the playlist without its
    `#EXT-X-DATERANGE` lines of that class (Twitch's side-by-side ad, which shrinks the stream into a corner beside an
    ad while the stream stays live), so the player keeps the stream full size.
  - `pickVariant(variants, wanted?): Variant | undefined`: without `wanted`, the first variant. Otherwise the variant
    with the same height and rounded frame rate, or else the one with the closest height (ties go to the earlier one).
  - `adsOver(text: string): boolean`: true when the last `twitch-stream-source` `#EXT-X-DATERANGE` back to the live
    (an attribute ending in `STREAM-SOURCE` set to `live`) has a `START-DATE` later than every `twitch-stitched-ad`
    range, and the playlist ends with at least `MIN_TRAILING_LIVE` (2) live `#EXTINF` segments. False without either
    range; an ad range with no `START-DATE` counts as later than any live one. `MIN_TRAILING_LIVE` is exported. Twitch keeps the ad segments in the
    playlist for about 30 s after that marker.
  - `stripAds(text: string): string`: removes `#EXTINF` segments whose title lacks `,live` (with their URL line, the
    tags between the two, and a preceding `#EXT-X-PROGRAM-DATE-TIME`), and all `#EXT-X-TWITCH-PREFETCH:` lines. An ad
    `#EXTINF` with no URL before the next `#EXTINF` is removed alone.
  - `hasSegments(text: string): boolean`: true if the playlist has at least one `#EXTINF` segment.
  - `lastLiveSegment(text: string): string | null`: the last `,live` `#EXTINF` line with its URL line (and any
    tag between the two). A `,live` `#EXTINF` with no URL is skipped.
  - `lastProgramTime(text: string): number | null`: the time (ms since the epoch) of the last
    `#EXT-X-PROGRAM-DATE-TIME` line, or null if there is none or it does not parse.
  - `interface SequenceTrack { seen; dates; end; last }`, `createSequenceTrack(): SequenceTrack` and
    `renumber(text: string, track: SequenceTrack): string`: the numbering of the segments served to one player, by
    the URL line of each `#EXTINF` (past any tag between them; see Invariants).

## Invariants

- Only two kinds of request are intercepted in `installWorkerHook`: master playlists matching `MASTER_PLAYLIST_RE`
  (`usher.ttvnw.net/api/channel/hls/<channel>.m3u8` or `usher.ttvnw.net/api/v2/channel/hls/<channel>.m3u8`) and media playlist URLs previously registered in
  `masterByMediaUrl`. Every other request is passed to the original `fetch` unchanged. Request URLs are trimmed
  before matching, because `buildAvcMaster` pads URL lines with spaces.
- Each new master playlist forgets the players gone for `GONE_MS` (30 min with no media playlist request, counted from
  their master if they made none): their URLs leave `masterByMediaUrl`, so their playlists pass through unchanged, and
  they leave `ChannelState.masters`. A channel left with no master is forgotten too, except the one of the new
  master (`forgetGone`). The debug traces (`traceFetch`) are kept in a `WeakMap`, so they go with their master.
- Non-`ok` responses are returned unmodified. Rewritten responses keep status and headers but drop `content-length`
  and `content-encoding` (`textResponse`).
- `StreamInfo.channel` is lower-cased from the master playlist URL.
- A backup's token and master playlist are requested once at a time per stream: playlists asked for while that
  request is in flight (two players of the channel, a refresh, a master loaded again) wait for it instead of sending
  their own. The requests in flight are kept with `StreamInfo.backupVariants`, which a new master of the channel keeps.
- `StreamInfo.backupVariants` is kept from one ad break to the next: a freshly requested backup playlist starts with a
  pre-roll of its own, an older one is past it. It is also kept when a new master playlist of the same channel is
  registered (a player reload, a quality change). A backup entry is deleted when its media playlist answers with an
  error or a request for that backup throws, and is requested again next time. The whole map is cleared when the
  player moves to another channel in the middle of this channel's ad break.
- Per-channel state (`ChannelState`: `info`, `avcMaster`, `useAvcMaster`, `breakEndedAt`, `restoredAt`,
  `failedRestores`, `swappedPlayer`, the stall watchdog (`lastFetch`, `watchdog`, `pending`, `stallReloads`, `reloadedAfter`), the break counters
  (`adBreak`, `breakStartedAt`, `bystanderRefreshes`, `adUiReloads`, `adFreePlayer`, `probedAt`), `fetches` and
  `masters`) outlives master playlists: each new master of a channel replaces `info`, and `avcMaster` when it has HEVC variants (a master without any, such as the picture-by-picture player's, keeps the old one), but keeps
  `inAd`, `lastGoodPlayer` and the rest, so a player reload during an ad break does not start a new break. While `useAvcMaster` is true and
  `avcMaster` exists, a master with HEVC variants is answered with its own H.264 copy (`buildAvcMaster`); a master
  without any (the picture-by-picture player's) is served as is, with its own token and variants.
- Every master fetch is a player of its own (`MasterPlaylist`: an `id` for the log, its variants, `hadAds` for its
  last media playlist, the last `adBreak` in which one of its media playlists had ads, and for the debug log
  `served`, `serving` and `sideAd`); `masterByMediaUrl` maps each variant URL to it. The variant requested is looked up in
  that player's own variants. During a break, a player with no ads in it (a bystander, e.g. the small
  picture-by-picture player Twitch shows beside some ads, or a reloaded player whose break is already over) does not
  end the break: only `BYSTANDER_REFRESHES` (6) ad-free bystander refreshes in a row, with no ad refresh in between,
  do. Bystander refreshes do not touch `lastFetch` or the stall watchdog, except those of a main player (its token's type is
  known and not `picture-by-picture`) loaded since a reload was asked for in the break (`isReloaded`): it is the player the
  watchdog looks after, and reloading it again could bring a pre-roll.
- While a main player is shown a pre-roll whole (`adsShown` without `adCut`, still playing), a backup the small player
  moves to is not kept as `swappedPlayer` (`setsBreakBackup`): the main one would leave its pre-roll through the normal
  swap, with no `preroll` flag, and the page would leave Twitch's pre-roll UI up. It only leaves it through
  `checkDuringPreroll`.
- A backup found once the break is over (a slow search, the player having moved to another channel) is not kept as
  `swappedPlayer`: the next break does not start on it.
- Once a backup is swapped in during a break (`swappedPlayer`, and `MasterPlaylist.backup` for that player), later ad
  refreshes only use that backup (`keepBackupPlaylist`): its playlist as is when it has no ads (`ad-swapped`), else
  another ad-free backup (`findCleanPlaylist` without that player type), which becomes the player's backup
  (`ad-swapped`; `renumber` keeps the segment numbers continuous), else the ad-free playlist of another player
  (below), else stripped (`ad-stripped`; its ads are left in once the player has been held for `MAX_HOLD_MS`, below). If it cannot be fetched
  twice in a row or within `BACKUP_WAIT_MS`, and it is the player's own backup (`MasterPlaylist.backup`), `swappedPlayer` is cleared,
  `reload-player` is emitted and the original playlist is stripped. A player that only has `swappedPlayer` (a new
  player) goes on to the search for an ad-free backup below. The original playlist
  is never served after a backup without a `reload-player` first, except once it is ad-free (or its ads are over) while the
  backup is in an ad with no new live segment: the player then goes back to it with no reload, on the numbers of
  `renumber`, rather than being held and then shown the backup's ad (`ownOrBackup`). Else a player stays on its backup after the break too,
  as long as the backup answers (`ownOrBackup`; a backup lost in the same way is cleared and `reload-player` is emitted), unless its
  variant is lower than the one the player asks (`MasterPlaylist.backupHeight`, see (d) below), or the player asks for an
  HEVC variant (a quality change): backups are H.264, so it gets its own ad-free playlist at once, with no reload, and
  leaves the backup. The debug log names
  the height of the backup variant actually served, not the one asked.
- `ChannelState.masters` keeps every master whose player still fetches (`isPlaying`: a request in the last
  `BYSTANDER_REFRESHES` of the channel) and, up to `MAX_MASTERS` (4), gone ones whose last playlist was ad-free. When
  every backup has ads, `fromAdFreePlayer` serves a player the playlist of another master with an ad-free one
  (`MasterPlaylist.borrowed`, tried first on later refreshes), and emits `ad-swapped` with `playerType`
  `'another player'`. That request has the same `BACKUP_TIMEOUT_MS` limit (`withTimeout`): a playlist that
  does not come in time, or a network error, is logged (`playlist of player #<id> not fetched:`), and so is an error
  answer (`playlist of player #<id> answered with an error`). The master is then dropped, marked `unanswered`: it may be
  gone, or the error a passing one. It is put back in `masters` when its own player fetches a media playlist again,
  unless a reload was asked for it (`reloadAsked`). A playlist with no segment is not used, but its master stays. In
  each case the next source is tried. A player loses its `borrowed` playlist when that one is not fetched or answers
  with an error, or once every other playlist was tried and none could be used. Not when the wait for the refresh
  ends first (`deadline`): it is tried again on the next one. A playlist whose ads are over (`adsOver`) counts as
  ad-free: it is served without the ad segments Twitch still keeps in it. Once the break is over, a borrowing player goes
  back to its own playlist, with no reload. A break does not end while another playing master had ads in it
  (`otherPlayerHasAds`).
- A new source, and another quality of the same one (each has addresses of its own), is lined up by the date of its live
  segments (`#EXT-X-PROGRAM-DATE-TIME`): with "Auto" quality this happens with no ad at all, and numbering its last segment
  after the last one served played the same 2 to 4 s twice. The old rule is kept when no date matches, or when the new
  source ends more than 1 segment before or 4 after the last one served.
- Before that rule, the live segment that follows the last one served gets the next number when it can be told
  (`startAfterLast`, `SequenceTrack.last`): the one after that segment (found by URL, or by date in another source), or
  the first one that starts once that segment is over (`DATE_TOLERANCE_MS`, 100 ms). Ads between the two are numbered as
  old ones, so a player spared an ad (stripped, or a backup in its place) does not play the end of it when its own
  playlist comes back with the ad still in it, nor a live segment twice. Ads with no live segment after them, or that
  follow an ad the player was served, are not passed over: they are left in. It cannot be told after an ad when the source
  changes, or with no dates; and a new source out of the reach above (1 segment before, 4 after) follows the old rule.
- Every media playlist served goes through `renumber` (`MasterPlaylist.sequence`): sources have their own
  `#EXT-X-MEDIA-SEQUENCE`, and a player served a lower number than before stalls for good. When the rule above does not
  apply, a segment URL already served keeps its number; a new source continues after the last number served. A pre-roll starts at 0 with a few
  segments: when a longer source follows it, its oldest segments are left out rather than numbered below 0.
- A player shown the ad from its start (an all-ads playlist with no live segment served to it yet, e.g. a pre-roll,
  `MasterPlaylist.adsShown` without `adCut`) gets every later media playlist of that break unchanged, live segments
  after the ad included, and no `reload-player` at its end: the ad plays whole, as with no blocker, and Twitch's ad UI
  closes by itself. Stripping, swapping or a reload for HEVC would cut it short, and a reload brings a new pre-roll.
  With `config.debug` on, the backups are still checked every `PROBE_MS` (10 s) from the start of the break
  (`checkDuringPreroll`, not awaited), for the log only (`probe, <n> s into the break: ...`): the player is not moved.
  With `config.prerollSwap` on (the default; not for HEVC), the check is awaited and the first ad-free backup is
  swapped to (`pre-roll, <n> s into the break: ... moving to it`, `ad-swapped` with `preroll: true`); the player then
  stays on the backup to the end of the break, like any swap, and still gets no `reload-player` at its end.
- A player shown the ad after live segments (left in after `MAX_HOLD_MS`, `MasterPlaylist.adCut`) has it cut short as
  soon as a source is ad-free, and may stay in Twitch's ad UI after the break: `reload-player` with `ifAdUi` is
  emitted right after its `ad-end`, and the page reloads the player only if Twitch's ad label is still up a few seconds
  later (a reload brings a fresh pre-roll, which may play whole). The player stays registered. It is sent at most once
  in a row (`ChannelState.adUiReloads`, reset by a break that ends without an ad cut short, or that starts
  `PRE_ROLL_WINDOW_MS` or more after the previous one ended), so the pre-roll of a reloaded player cannot start a loop. `adsShown` and `adCut` are cleared when the player gets
  ads in a new break.
- A playlist that stripping leaves without any `#EXTINF` segment gets the last live segment served to the same player
  appended (`MasterPlaylist.lastLiveSegment`), never another player's: a segment of an earlier load of the channel,
  maybe minutes old or of another codec, makes Twitch's player fail with a network error. If none was served to it yet
  (a fresh player on an all-ads playlist, e.g. a pre-roll or a reload during a break), the playlist is served unchanged
  ("ads left in", `ad-shown` during a break): the ad plays, but the player never receives an empty playlist.
- A player is held on its last live segment (a frozen video) for at most `MAX_HOLD_MS` (10 s), counted from the first
  refresh with no live segment newer than the last one served to it. Older live segments still in the playlist do not
  count: Twitch keeps them there for about 30 s after an ad starts (`MasterPlaylist.heldSince`, cleared by any refresh served something else, `MasterPlaylist.holding`).
  After that its playlist is served unchanged ("ads left in", `adsShown` and `adCut`, one `ad-shown` each time it starts: `adsLeftIn`): with no ad-free source, the
  ad is better than a spinner for the whole break. The refreshes still try the backups first (`findCleanPlaylist`,
  then another player's ad-free playlist), so the player leaves the ad soon after a source is ad-free.
- New sessions (`tryNewSessions`): when every kept backup has ads and no other player is ad-free, new sessions are asked
  for (`findNewSession`): a mid-roll can reach every kept session, while a new one may have no ads, as after a reload of
  the page. The player is moved to an ad-free one like to any backup, with no reload. Not within `NEW_SESSIONS_MS` (60 s)
  of the last search that opened sessions on the channel: a new session often gets a pre-roll of its own, and opening
  many seemed to make that more likely. Also done by the checks of a pre-roll shown whole (`checkDuringPreroll` with
  `prerollSwap`).
- Search throttle (`searchAdFree`): once a search for an ad-free source (other backups, then another player's
  playlist) found none, that player's refreshes search again only after `SEARCH_RETRY_MS` (3 s,
  `MasterPlaylist.noAdFreeAt`, per player): in between they strip at once, with no backup request (the player's own
  backup is still fetched). Otherwise every refresh, about one a second while held, asks for every backup playlist
  again, hundreds of requests over a long break where every backup gets ads. A fresh player's first search is never
  skipped.
- Stall watchdog: while `inAd`, every media playlist request (except a bystander's) re-arms a `STALL_TIMEOUT_MS` (8 s) timer and resets the
  reload count (a bystander that is the reloaded player, `isReloaded`, only re-arms the timer). When it fires, `reload-player` is emitted with `stalledSince` (the `Date.now()` of the last request)
  and the timer is re-armed, at most `MAX_STALL_RELOADS` (3) times per stall. If it fires once more after the last
  reload (the stream most likely ended during the break), the break is ended as when the player moves to another
  channel (see below): `ad-end`, no `reload-player`, and `breakEndedAt` is set. It is stopped when the break
  ends. While a media playlist request
  of the channel is still being answered (`pending`, as during a slow search for an ad-free source), it does nothing
  and is re-armed: the player waits on the hook, it is not stalled.
- Ad-break events are emitted in order: `ad-start` once per break, then `ad-swapped` or `ad-stripped` on each ad
  refresh (or `ad-shown`, once each time its ads start to be left in), then `ad-end` once the playlist of a player that had ads in the break has no ad markers or `adsOver` says its ads
  are over, or after `BYSTANDER_REFRESHES` (see above). `ad-start`, `ad-swapped`, `ad-stripped` and `ad-shown` carry
  `small: true` when they are about the small picture-by-picture player (`isSmall`: the token's player type is
  `picture-by-picture`, or unknown while a master of the channel named another type, `ChannelState.mainTypeSeen`; with
  no type known at all, every player passes for the main one). The page's banner, ad UI and mirror follow the main
  player only. When `adsOver` ends the break, the playlist is still served as
  is: `renumber` numbers its old ad segments before the live ones the player gets next. During a break, after each media playlist request, `ad-free-player` is sent when
  whether the small player (a playing master, `isPlaying`, with `hadAds` false and the token's player type
  `picture-by-picture` or unknown: not a main player just reloaded) is ad-free changes (`ChannelState.adFreePlayer`, false at
  the start of each break): the page shows the small picture-by-picture player only while it has no ad. No `ad-swapped`, `ad-stripped` or `ad-shown` is emitted outside a break
  (`NOTICES_IN_BREAK`), since no `ad-end` would follow to take the notice down: the ads of a backup that a player stays
  on after the break are stripped silently, and a backup found after the player moved to another channel is not announced. A master playlist of another channel also ends every
  break in progress on the other channels (the player moved away, so their playlists are no longer fetched; on the page, only if `takesOver(channel)`): `ad-end`
  is sent for each, and their `inAd`, `backupVariants`, `swappedPlayer` and `useAvcMaster` are cleared, with no
  `reload-player`. Their `breakEndedAt` is set, as at every end of a break. A media playlist asked for before
  that move and answered after it starts no break (`ChannelState.moves`): its ads are only stripped, or
  the player stays on the backup or the other player's playlist it is on. It also stops the stall watchdog of every
  other channel.
- `reload-player` is emitted (a) during an ad break, instead of a swap, the first time the requested variant is HEVC
  and `avcMaster` exists (sets `useAvcMaster`). It is sent once per break and player (`MasterPlaylist.hevcAskedIn`: also in the
  next break, if the page did not carry it out), then only retried (see below). While the requested
  variant is HEVC and `avcMaster` exists, ads are only stripped (`ad-stripped`), never swapped for an H.264 backup; a
  swap can only happen on a later refresh, once the reloaded player requests an H.264 variant. (b) right after `ad-end`,
  with `ifAdUi`, if the player that ends the break, or a main player still playing, was shown an ad cut short in it
  (`adCut`, see above; `wasAdCut`: the small player's ads can outlast the main player's); a player on a backup or on the
  H.264 variants stays there, and is served its backup (`ownOrBackup`) on that refresh too, not the original playlist. (c) when the spliced backup is lost, and by the
  stall watchdog (see above). (d) for a better quality, on an ad-free refresh outside a break, once
  `HEVC_RESTORE_MS * 2 ** failedRestores` (2 min, doubled per failure) have passed since `breakEndedAt` and no such
  reload was sent since then (`mayRestore`): to go back to the HEVC variants while `useAvcMaster` is set and the
  requested URL has trailing spaces (an HEVC slot of `avcMaster`, so the player wants 1440p or more; it clears
  `useAvcMaster`), else to leave a backup whose variant is lower than the requested one (`shouldLeaveBackup`, e.g. the
  autoplay type, 360p at most). That is checked after the backup variant for the request is picked, so a player
  that Twitch's automatic quality moved down and back up to a height the backup has stays on it. Both set
  `restoredAt`. An ad break that starts less than `PRE_ROLL_WINDOW_MS` (60 s)
  after it counts as a pre-roll caused by it (`failedRestores`); after `MAX_HEVC_RESTORES` (3) the channel stays
  where the breaks leave it until it is left. A break in which no ad was cut short emits no `reload-player` at its end.
- A reload of (a), (c) or (d) is asked for one master (`reload`, which drops it from `masters`: its ads no longer hold
  the break). If that master's player
  still requests its media playlists `RELOAD_RETRY_MS` (10 s) later, the page did not reload it (paused, or not
  found): it is put back in `masters`, where the next asks leave it, and `reload-player` is emitted again on that request, up to `MAX_RELOAD_ASKS` (3) in all for the master (for (a), in each break). It is
  not asked again once a break started or ended since the last ask (`reloadAsked`), nor by the playlist that starts or may end one: the reason for it may be gone. Nor is it
  asked again when its reason no longer holds (`stillNeeded`): the HEVC variant is no longer played or needed, the
  player is on a new backup, or it no longer has to leave its backup (as when it asks for an HEVC variant, which takes it
  off the backup with no reload).
- `findCleanPlaylist` requests every backup in `config.backupPlayers` at once, and returns the first ad-free one in
  configured order, except that `info.lastGoodPlayer` comes first. It returns as soon as that one is known: the
  requests still pending go on, and only fill the variant cache. A backup playlist is accepted only if `hasAds(text, config.adMarkers)` is false, and only if it is at most `MAX_BACKUP_LAG_MS` behind the playlist the player asked for (both by `lastProgramTime`; the check is skipped when either has no time). One further behind is logged (`backup <name> is <n> s behind the stream`) and skipped, so the next backup is tried; it is not remembered as the last good player. A backup the player is already on is kept whatever its time. A backup is skipped
  when GQL answers with an error or without a usable token, or when the usher or media playlist answers with an
  error, the backup master playlist has no variants (such a playlist is not cached), or the media playlist has no
  segment (an empty body or an error page has no ad marker either; logged as `backup <name> has no segment`, and the
  session is asked again next time); each skipped or ad backup is
  logged (`backup <name> failed` or `backup <name> has ads`, the name from `backupName`). Thrown errors are logged (`backup failed:`) and also
  skip that backup.
- Backup tokens are first requested with only `Client-ID`: with the session headers (`SESSION_HEADERS`:
  `Client-Integrity`, `X-Device-Id`, `Client-Version`, `Client-Session-Id`) Twitch counts a backup as one more view of
  the session and can give it a pre-roll of its own. When GQL refuses that token, it is requested again with only
  `Client-ID` and `X-Device-Id` set to a made-up device (`randomDeviceId`, one per backup finder, so per worker).
  Only when GQL refuses that one too, and some session header is known, is the same token requested a third time with
  the known ones (logged as
  `backup refused without the session headers, asking with them:`). `Authorization` goes with them only when
  `config.sendAuthorization` is true. A token request that throws (the request fails, or the reply is not JSON) counts
  as a refusal, and the next identity is still tried. Each refusal is logged with its reason
  (`backup access refused: <name> (none|device|session) <reason>`): `status <n>`, the messages of the GQL errors,
  `empty answer`, `not JSON`, or the error thrown. AdSwap's own words in these lines leave out `token` and `http`: the
  bug report form drops the lines that have them.
- Every backup request (each token, the master and the media playlist) is aborted once it has taken
  `BACKUP_TIMEOUT_MS`, body included, and counts as failed: a token as refused, so the next identity is tried; a master
  or media playlist as a failed backup (`backup failed: <name> Error: no answer in 5000 ms`), so the next backup is used.
  Without it, one request that never answers held that backup, every playlist sharing its variant request, and the
  result of `findCleanPlaylist` (which waits for the backups in order) for good.
- A backup can take several such requests in a row, so a player's wait has a limit of its own, `BACKUP_WAIT_MS` (8 s):
  `keepBackupPlaylist` then gives the backup up (`backup given up: <name> Error: no answer in 8000 ms`), and
  `findCleanPlaylist` counts the backups with no answer yet as failed and still uses one that answered. The requests in
  flight go on up to their own limit, and only fill the variant cache. During a break it is one limit for the whole
  playlist request (`deadline` in `processMediaPlaylist`): the player's backup, then the others, then another player's
  playlist, then new sessions. A step is not started once it is past, and new sessions only with `MIN_NEW_SESSIONS_WAIT_MS` (2 s) left. A player not yet on
  the break's backup waits for it half of that limit at most, so that the others can still be searched. When the break's backup (`swappedPlayer`) is lost for a player
  that is not on it, `swappedPlayer` is cleared, so the next refresh searches at once instead of waiting for it again.
- A backup master playlist is requested with the page's usher URL, its `sig` and `token` replaced. If that URL has a
  `play_session_id`, every backup request gets a new one (`randomPlaySessionId`), so a backup is never a second
  playback of the page's session; a URL without one gets none.
- The `message` listener calls `stopImmediatePropagation()` on every message with a string `__adswap` field, so these
  messages never reach Twitch's own worker code (it must be registered before Twitch's listener).
- Only live streams are handled: the access token query is sent with `isLive: true`, `isVod: false`.
- The fetch hook never breaks the player: if handling a master or media playlist throws, the error is reported
  (`reportError`: `master playlist: error` or `media playlist: error player #<n>`, the first of each also as a console
  warning) and the player gets the playlist as Twitch served it. A failed
  or refused request is passed on as it is. A `postMessage` that throws (log, capture or event) is dropped.

## Side Effects

- `console.warn` for the first error of each kind that AdSwap did not expect (`reportError`), with `debug` on or off.
- Overwrites `scope.fetch` in the worker global scope (`hook.ts`).
- Network: `POST https://gql.twitch.tv/gql` (`PlaybackAccessToken_Template`) with `Client-ID: config.clientId`, then
  `GET` of the original master playlist URL (`usher.ttvnw.net/api/[v2/]channel/hls/<channel>.m3u8`) with the token (and a new `play_session_id` if the page's had one), then the chosen backup media playlist
  (`backup.ts`). The GQL request carries `Content-Type: text/plain;charset=UTF-8`; a refused token is asked again with
  a made-up `X-Device-Id`, then with the session headers (see Invariants). During a break, the media playlists of the
  channel's other players are fetched too (`fromAdFreePlayer`).
- Posts `WorkerEvent` messages (`ad-start`, `ad-swapped`, `ad-stripped`, `ad-shown`, `ad-end`, `ad-free-player`, `reload-player`) to the page via
  `scope.postMessage`.
- Console logging through `createLogger('[AdSwap/worker]', config.debug, sink)` when `debug` is on; the sink posts
  each line to the page as `{ __adswap: 'log', line }`, which keeps it in `__adswapLog`. Debug only: every 30 s each
  player logs its fetch count, asked height, what it is served and its sequence (`traceFetch`), and each master logs
  its token fields (`player #<n> token:`, `describeToken`). Each `#EXT-X-DATERANGE`
  class of a player's media playlist that is not in `KNOWN_DATERANGE_CLASSES` is logged once
  (`unknown DATERANGE class <name>`), to spot a new kind of ad.
- A main media playlist, and another player's playlist lent to it, loses its `twitch-maf-ad` ranges (`removeSideAds`)
  before anything else reads it: they are no
  ad break and are never served. With debug logs on, the first playlist of a player that had one logs
  `side-by-side ad range removed`. Capture and the unknown-class log see the playlist as Twitch served it.
- With `config.capture` on, posts `CaptureMessage`s (`{ __adswap: 'capture', playlist }`) to the page: the players'
  media playlists around each break, as Twitch served them, before any change (`capture.ts`).
- In-memory state only (`channels`, `masterByMediaUrl`, `gqlHeaders`, `StreamInfo` caches); no storage.
  Players gone for `GONE_MS` leave `masterByMediaUrl`, and a channel left with no player leaves `channels`
  (`forgetGone`, run on each new master playlist). The rest is freed when the worker ends.

## Verification

- Run: `npm test` (worker tests are `test/playlist.test.ts`, `test/worker-hook.test.ts`, `test/ad-break.test.ts` (whole
  breaks, as a simulated player plays them) and `test/capture.test.ts`)
