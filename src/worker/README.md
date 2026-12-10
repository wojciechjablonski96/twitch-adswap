# src/worker

## Overview

Code that runs inside Twitch's player Web Worker. It replaces the worker's `fetch` so that HLS media playlists
containing stitched ads are swapped for an ad-free playlist from a backup player type, or stripped of ad segments when
no backup is clean. The page side ([`../page/README.md`](../page/README.md)) prepends this bundle to Twitch's worker
source and sets the configuration global before it runs.

## Interface

- `main.ts`: worker entry point. Reads `globalThis[CONFIG_GLOBAL]` (`__ADSWAP_CONFIG__`) and calls `installWorkerHook`
  only if a config is present. Bundled by `scripts/build.ts` into the `__WORKER_CODE__` string.
- `hook.ts`:
  - `interface WorkerScope { fetch; postMessage(message); addEventListener('message', listener) }`: the subset of the
    worker global scope the hook uses (tests pass a fake).
  - `installWorkerHook(scope: WorkerScope, config: Config): void`: replaces `scope.fetch`, registers a `message`
    listener for page messages, and posts `WorkerEvent`s to the page.
- `backup.ts`:
  - `interface StreamInfo { channel; masterUrl; variants; backupVariants; lastGoodPlayer; inAd }`: per-stream state.
    `masterUrl` is the original master playlist URL; each backup usher request reuses it (same path, so the same API
    version, and same query) with `sig` and `token` replaced by the backup token.
  - `interface CleanPlaylist { text; playerType }`.
  - `interface BackupDeps { config; fetch; getHeaders; log }`.
  - `createBackupFinder(deps: BackupDeps)`: returns
    `findCleanPlaylist(info: StreamInfo, wanted?: Variant): Promise<CleanPlaylist | null>`.
- `playlist.ts` (pure HLS helpers, no I/O):
  - `interface Variant { url; height; frameRate; name }`.
  - `parseAttributes(line: string): Record<string, string>`: parses a tag attribute list, including quoted values.
  - `parseMasterPlaylist(text: string): Variant[]`: one `Variant` per `#EXT-X-STREAM-INF` line followed by a URL line.
  - `hasAds(text: string, markers: readonly string[]): boolean`.
  - `pickVariant(variants, wanted?): Variant | undefined`: without `wanted`, the first variant. Otherwise the variant
    with the same height and rounded frame rate, or else the one with the closest height (ties go to the earlier one).
  - `stripAds(text: string): string`: removes `#EXTINF` segments whose title lacks `,live` (with their URL line and a
    preceding `#EXT-X-PROGRAM-DATE-TIME`), and all `#EXT-X-TWITCH-PREFETCH:` lines.

## Invariants

- Only two kinds of request are intercepted in `installWorkerHook`: master playlists matching `MASTER_PLAYLIST_RE`
  (`usher.ttvnw.net/api/channel/hls/<channel>.m3u8` or `usher.ttvnw.net/api/v2/channel/hls/<channel>.m3u8`) and media playlist URLs previously registered in
  `streamsByMediaUrl`. Every other request is passed to the original `fetch` unchanged.
- Non-`ok` responses are returned unmodified. Rewritten responses keep status and headers but drop `content-length`
  and `content-encoding` (`textResponse`).
- `StreamInfo.channel` is lower-cased from the master playlist URL.
- `StreamInfo.backupVariants` is cleared on every transition into and out of an ad break (`inAd` toggles), so each ad
  break uses fresh access tokens. A backup entry is also deleted when its media playlist answers with an error or a
  request for that backup throws.
- Ad-break events are emitted in order: `ad-start` once per break, then `ad-swapped` or `ad-stripped` on each ad
  refresh, then `ad-end` once the playlist has no ad markers.
- `findCleanPlaylist` tries `config.backupPlayers` in configured order, except that `info.lastGoodPlayer` is tried
  first. A backup playlist is accepted only if `hasAds(text, config.adMarkers)` is false. A backup is skipped without
  logging when GQL answers with an error or without a usable token, or when the usher or media playlist answers with an
  error or the backup master playlist has no variants (such a playlist is not cached). Thrown errors are logged
  (`backup failed:`) and also skip that backup.
- The `Authorization` header is forwarded to GQL only when `config.sendAuthorization` is true. `Client-Integrity`,
  `X-Device-Id`, `Client-Version` and `Client-Session-Id` are forwarded when known (`FORWARDED_HEADERS`).
- The `message` listener calls `stopImmediatePropagation()` on every message with a string `__adswap` field, so these
  messages never reach Twitch's own worker code (it must be registered before Twitch's listener).
- Only live streams are handled: the access token query is sent with `isLive: true`, `isVod: false`.

## Side Effects

- Overwrites `scope.fetch` in the worker global scope (`hook.ts`).
- Network: `POST https://gql.twitch.tv/gql` (`PlaybackAccessToken_Template`) with `Client-ID: config.clientId`, then
  `GET` of the original master playlist URL (`usher.ttvnw.net/api/[v2/]channel/hls/<channel>.m3u8`) with the token, then the chosen backup media playlist
  (`backup.ts`).
- Posts `WorkerEvent` messages (`ad-start`, `ad-swapped`, `ad-stripped`, `ad-end`) to the page via
  `scope.postMessage`.
- Console logging through `createLogger('[AdSwap/worker]', config.debug)` when `debug` is on.
- In-memory state only (`streamsByMediaUrl`, `gqlHeaders`, `StreamInfo` caches); no storage. `streamsByMediaUrl` is
  never pruned: it grows with each master playlist loaded by the same worker and is freed when the worker ends.

## Verification

- Run: `npm test` (worker tests are `test/playlist.test.ts` and `test/worker-hook.test.ts`)
