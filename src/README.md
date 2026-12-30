# src

## Overview

All runtime code of AdSwap for Twitch. It is split into two bundles that run in different contexts: `page/` on the Twitch
page and `worker/` inside Twitch's player Web Worker. The files directly in `src/` are shared by both: the
configuration, the logger, and the message protocol between page and worker.

## Interface

- `config.ts`:
  - `interface BackupPlayer { playerType: string; platform: string; name?: string }` and `backupName(backup)`: its
    `name`, or else its `playerType`.
  - `interface Config { clientId; backupPlayers; adMarkers; sendAuthorization; showBanner; debug; prerollSwap; capture }`.
  - `DEFAULT_CONFIG: Config`: Twitch web `clientId`, backup players `site`/web, `site`/ios (named `site-ios`),
    `embed`/web, `popout`/web, `autoplay`/android, `picture-by-picture`/web (each name at most once: the backup
    cache, `lastGoodPlayer`, the logs and the events tell backups apart by it), ad markers `stitched`, `twitch-stitched-ad`,
    `X-TV-TWITCH-AD`, `sendAuthorization: false`,
    `showBanner: true`, `prerollSwap: true` (move a pre-roll shown whole to an ad-free backup), `capture: false`, and
    `debug` true only when the build defines `__DEBUG__` as `true`.
  - `DEBUG_STORAGE_KEY` (`'adswapDebug'`) and `debugFlagSet(storage)`: true when `localStorage.adswapDebug` is `'1'` (false if the storage cannot be read). The page
    turns `debug` on when it is set, in any build.
  - `storageFlagSet(storage, key)`: true when that key is `'1'`.
  - `PREROLL_SWAP_STORAGE_KEY` (`'adswapPrerollSwap'`) and `prerollSwapOn(storage)`: true unless that key is `'0'`. The
    page turns `prerollSwap` off when `localStorage.adswapPrerollSwap = '0'`.
  - `CAPTURE_STORAGE_KEY` (`'adswapCapture'`) and `captureFlagSet(storage)`: true when that key is `'1'`. The page turns
    `capture` on when it is set.
- `log.ts`:
  - `type Logger = (...args: unknown[]) => void`.
  - `logTime(): string`: the UTC time now as `HH:MM:SS.mmm`, put after the prefix of every console message.
  - `recordLogLine(line: string)`: appends a line to `globalThis.__adswapLog`, which keeps the newest `MAX_RECORDED`
    (3000) lines, for a reader with no access to the console.
  - `createLogger(prefix: string, enabled: boolean, sink = recordLogLine): Logger`: when enabled, `console.log` with
    the prefix and `logTime()`, then the same line as text (non-string arguments as JSON) to `sink`; a no-op
    otherwise. The page uses the default sink; the worker's sink posts `{ __adswap: 'log', line }` to the page, which
    records it with `recordLogLine` (see [`worker/hook.ts`](./worker/hook.ts) and
    [`page/worker-hook.ts`](./page/worker-hook.ts)).
  - `reportError(log, what, ...details)`: for an error AdSwap did not expect (a bug, or something Twitch changed). Logs
    it, and shows the first one of each `what` per `Logger` as a `console.warn`, with debug logs on or off. A failure
    that is part of normal use (a backup that does not answer) only goes to the log.
  - `guarded(log, what, run, fallback)`: runs `run`. If it throws, reports `<what> setup failed:` with the error
    (`reportError`) and returns `fallback`. The page runs each UI setup step through it (see [`page/install.ts`](./page/install.ts)).
- `messages.ts`:
  - `CONFIG_GLOBAL = '__ADSWAP_CONFIG__'`: global the worker reads its config from.
  - `GQL_HEADER_NAMES`: `Client-Integrity`, `X-Device-Id`, `Client-Version`, `Client-Session-Id`, `Authorization`.
  - `type GqlHeaderName`, `type GqlHeaders = Partial<Record<GqlHeaderName, string>>`.
  - `interface HeadersMessage { __adswap: 'headers'; headers: GqlHeaders }` (page to worker).
  - `type WorkerEvent`: `ad-start`, `ad-swapped` (with `playerType`, and `preroll: true` when a pre-roll shown whole is cut short by `prerollSwap`), `ad-stripped`, `ad-shown` (its ads are left in: no source is ad-free), `ad-end`, `ad-free-player` (with `available`: during a break, whether another player of the channel plays an ad-free playlist), `reload-player` (with an optional `stalledSince`, or `ifAdUi: true` to reload only if Twitch's ad UI is still up a few seconds later), each
    with `channel` (worker to page). `reload-player` asks the page to reload Twitch's player: codec change (HEVC to H.264
    and back), Twitch's ad UI left up after an ad left in is cut, a stalled player (`stalledSince`), or leaving a
    lower-quality backup after the break.
  - `type NoticeEvent`: every `WorkerEvent` but `ad-free-player`, the ones the banner and Twitch's ad notice follow.
  - `interface CapturedPlaylist { player; channel; url; at; ads; text }`: a player's media playlist as Twitch served
    it, and `interface CaptureMessage { __adswap: 'capture'; playlist }` (worker to page, with `capture` on; not a
    `WorkerEvent`).
  - `isAdSwapMessage(data: unknown): data is { __adswap: string }`.
  - `isWorkerEvent(data: unknown): data is WorkerEvent`: an AdSwap message whose type is one of the seven events (`WORKER_EVENT_TYPES`).
- Subdirectories:
  - [`page/`](./page/README.md): page-side hooks (`Worker` replacement, GQL header capture, banner, Twitch's ad UI and
    display ads, separate video ads, picture-by-picture mirror, player reload, capture and log records).
  - [`worker/`](./worker/README.md): worker-side `fetch` hook, backup stream lookup, HLS playlist helpers.

## Invariants

- Every message exchanged between page and worker carries a string `__adswap` discriminator; `isAdSwapMessage` is the
  only check both sides use to recognize (and hide from Twitch) AdSwap messages.
- The page and worker communicate only through `CONFIG_GLOBAL` (set once in the worker source) and `postMessage` with
  `HeadersMessage` (page to worker) and `WorkerEvent`, `CaptureMessage` and `{ __adswap: 'log', line }` (worker to
  page); they share no other state.
- `Config` must stay JSON-serializable: the page embeds it in the worker source with `JSON.stringify`.
- `__DEBUG__`, `__WORKER_CODE__` and `__VERSION__` are build-time constants defined by `scripts/build.ts`; `DEFAULT_CONFIG.debug`
  falls back to `false` when `__DEBUG__` is undefined.

## Side Effects

- `reportError` writes to `console.warn`, once for each kind of error, also when the `Logger` is not enabled.
- An enabled `Logger` writes to `console.log` and passes each line to its sink: by default
  `globalThis.__adswapLog` (memory, at most 3000 lines); the worker's sink posts it to the page. See the subdirectory contracts for the
  page and worker side effects.

## Verification

- Run: `npm test`
