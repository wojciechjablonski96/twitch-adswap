# src

## Overview

All runtime code of Twitch AdSwap. It is split into two bundles that run in different contexts: `page/` on the Twitch
page and `worker/` inside Twitch's player Web Worker. The files directly in `src/` are shared by both: the
configuration, the logger, and the message protocol between page and worker.

## Interface

- `config.ts`:
  - `interface BackupPlayer { playerType: string; platform: string }`.
  - `interface Config { clientId; backupPlayers; adMarkers; sendAuthorization; showBanner; debug; prerollSwap; capture }`.
  - `DEFAULT_CONFIG: Config`: Twitch web `clientId`, backup players `site`/web, `embed`/web, `popout`/web,
    `channel_home_live`/web, `autoplay`/android, `picture-by-picture`/web (each `playerType` at most once: the backup
    cache, `lastGoodPlayer` and the events tell backups apart by it), ad markers `stitched`, `twitch-stitched-ad`,
    `X-TV-TWITCH-AD`, `EXT-X-CUE-OUT`, `sendAuthorization: false`,
    `showBanner: true`, `prerollSwap: true` (move a pre-roll shown whole to an ad-free backup), `capture: false`, and
    `debug` true only when the build defines `__DEBUG__` as `true`.
  - `debugFlagSet(storage)`: true when `localStorage.adswapDebug` is `'1'` (false if the storage cannot be read). The page
    turns `debug` on when it is set, in any build.
  - `storageFlagSet(storage, key)`: true when that key is `'1'`.
  - `PREROLL_SWAP_STORAGE_KEY` (`'adswapPrerollSwap'`) and `prerollSwapOn(storage)`: true unless that key is `'0'`. The
    page turns `prerollSwap` off when `localStorage.adswapPrerollSwap = '0'`.
  - `CAPTURE_STORAGE_KEY` (`'adswapCapture'`) and `captureFlagSet(storage)`: true when that key is `'1'`. The page turns
    `capture` on when it is set.
- `log.ts`:
  - `type Logger = (...args: unknown[]) => void`.
  - `logTime(): string`: the UTC time now as `HH:MM:SS.mmm`, put after the prefix of every console message.
  - `createLogger(prefix: string, enabled: boolean): Logger`: `console.log` with the prefix and `logTime()`, or a no-op.
- `messages.ts`:
  - `CONFIG_GLOBAL = '__ADSWAP_CONFIG__'`: global the worker reads its config from.
  - `GQL_HEADER_NAMES`: `Client-Integrity`, `X-Device-Id`, `Client-Version`, `Client-Session-Id`, `Authorization`.
  - `type GqlHeaderName`, `type GqlHeaders = Partial<Record<GqlHeaderName, string>>`.
  - `interface HeadersMessage { __adswap: 'headers'; headers: GqlHeaders }` (page to worker).
  - `type WorkerEvent`: `ad-start`, `ad-swapped` (with `playerType`), `ad-stripped`, `ad-shown` (its ads are left in: no source is ad-free), `ad-end`, `ad-free-player` (with `available`: during a break, whether another player of the channel plays an ad-free playlist), `reload-player` (with an optional `stalledSince`), each
    with `channel` (worker to page). `reload-player` asks the page to reload Twitch's player.
  - `type NoticeEvent`: every `WorkerEvent` but `ad-free-player`, the ones the banner and Twitch's ad notice follow.
  - `interface CapturedPlaylist { player; channel; url; at; ads; text }`: a player's media playlist as Twitch served
    it, and `interface CaptureMessage { __adswap: 'capture'; playlist }` (worker to page, with `capture` on; not a
    `WorkerEvent`).
  - `isAdSwapMessage(data: unknown): data is { __adswap: string }`.
  - `isWorkerEvent(data: unknown): data is WorkerEvent`: an AdSwap message whose type is one of the five events.
- Subdirectories:
  - [`page/`](./page/README.md): page-side hooks (`Worker` replacement, GQL header capture, banner).
  - [`worker/`](./worker/README.md): worker-side `fetch` hook, backup stream lookup, HLS playlist helpers.

## Invariants

- Every message exchanged between page and worker carries a string `__adswap` discriminator; `isAdSwapMessage` is the
  only check both sides use to recognize (and hide from Twitch) AdSwap messages.
- The page and worker communicate only through `CONFIG_GLOBAL` (set once in the worker source) and `postMessage` with
  `HeadersMessage` / `WorkerEvent`; they share no other state.
- `Config` must stay JSON-serializable: the page embeds it in the worker source with `JSON.stringify`.
- `__DEBUG__`, `__WORKER_CODE__` and `__VERSION__` are build-time constants defined by `scripts/build.ts`; `DEFAULT_CONFIG.debug`
  falls back to `false` when `__DEBUG__` is undefined.

## Side Effects

- None in the shared files beyond `console.log` from an enabled `Logger`. See the subdirectory contracts for the
  page and worker side effects.

## Verification

- Run: `npm test`
