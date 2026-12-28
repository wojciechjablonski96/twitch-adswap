<!-- Generated: 2026-12-22 | Files scanned: 34 | Token estimate: ~580 -->

# Worker (`src/worker/`)

## Fetch Routes (`hook.ts`, `scope.fetch`)

```
usher .../channel/hls/<channel>.m3u8 -> registerMaster -> master, or its H.264 copy (useAvcMaster)
known media playlist URL             -> removeSideAds -> processMediaPlaylist -> renumber -> player
anything else, or a non-ok answer    -> passed through unchanged
an error in our code                 -> logged, the first also as a console warning; Twitch's own playlist is served
```

## `processMediaPlaylist`

```
no ads (or adsOver)
  bystander during a break -> ownOrBackup
  else end the break (ad-end) -> maybe reload for quality (shouldRestoreHevc, shouldLeaveBackup) -> ownOrBackup
ads
  1 start the break (ad-start)
  2 ad shown from its start -> checkDuringPreroll -> swapTo, else leave it
  3 HEVC player with an H.264 copy -> reload('hevc'), strip meanwhile
  4 on a borrowed playlist -> stay on it (fromAdFreePlayer)
  5 on a backup -> keepBackupPlaylist; if it has ads -> searchAdFree(except it) -> strip
  6 searchAdFree -> strip
```

- `searchAdFree`: `findCleanPlaylist` -> `swapTo`, else `fromAdFreePlayer`, else null (retried after 3 s).
- `strip`: `stripAds` -> hold on the last live segment (10 s) -> leave the ad in. A fresh player skips the hold.
- `armWatchdog`: no playlist request for 8 s in a break -> `reload-player`, 3 times at most.
- `reload` / `retryReload` / `stillNeeded`: ask the page again after 10 s, 3 asks at most.

## Backup Lookup (`backup.ts`, `createBackupFinder`)

```
findCleanPlaylist: all backups at once, last good one first, 8 s in all
  fetchBackup -> getBackupVariants (cached, shared in flight)
                   -> getAccessToken: no identity -> random device -> session headers
                   -> usher master with the new sig + token
              -> pickVariant -> media playlist
  accept: has segments, no ad markers, at most 20 s behind the live
keepBackupPlaylist: the player's current backup, 2 tries, 8 s in all
```

Each request is aborted after 5 s (`withTimeout`).

## Key Files

- `hook.ts` (1030 lines): break state machine, reloads, watchdog
- `backup.ts` (368): tokens, backup playlists
- `playlist.ts` (311): `parseMasterPlaylist`, `buildAvcMaster`, `hasAds`, `adsOver`, `stripAds`, `pickVariant`, `renumber`
- `capture.ts` (43): `createPlaylistCapture`
