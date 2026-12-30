# src/page

## Overview

Code that runs on the Twitch page (main thread) as the userscript or uBlock Origin scriptlet. It replaces
`window.Worker` so Twitch's player worker starts with the worker bundle ([`../worker/README.md`](../worker/README.md))
in front of its own source, captures the GQL request headers the site sends and forwards them to the worker, and shows
a banner on the player during ad breaks. When the worker asks for it, it reloads Twitch's player.

## Interface

- `main.ts`: page entry point. It only calls `installAdSwap` with the page's `window` (`globalThis`), `document`,
  `location`, `localStorage`, `DEFAULT_CONFIG` and the build constants. The build replaces `__WORKER_CODE__` with the
  bundled worker code and `__VERSION__` with the version.
- `install.ts`: `installAdSwap(deps: InstallDeps): void`. `InstallDeps` is `{ win, doc, location, storage, workerCode,
version, defaults }`: `storage` is a function that returns `localStorage` (reading it can throw). It runs only when
  `location.hostname` is `twitch.tv` or a subdomain and `win.__twitchAdSwapInstalled` is not set. The config is
  `defaults` overridden by `localStorage` flags ([`../config.ts`](../config.ts)): `debug` on with `debugFlagSet`
  (`adswapDebug = '1'`), `prerollSwap` off with `prerollSwapOn` (`adswapPrerollSwap = '0'`), `capture` on with
  `captureFlagSet` (`adswapCapture = '1'`). It wires `captureGqlHeaders` and `hookPagePlaylists` to
  `hookWorkerConstructor`, and starts `hideSeparateVideoAds(doc, log)`. Each UI setup step (banner, ad UI hiders,
  display ads, separate video ads, picture-by-picture mirror, user input listener), the GQL header capture (which then
  gives no headers) and the page playlists hook run through `guarded` ([`../log.ts`](../log.ts)): a step that throws is
  logged and left out, and the Worker hook is still installed. Worker events go to `createPageEvents` (see
  `events.ts`); the start and the end of each break it follows are logged, the start with `version`. The
  picture-by-picture mirror sets the banner to `PBYP_MIRROR_TEXT` while it shows the live and back to the last break
  text when it stops (`onMirror` of `createPageEvents`).
- `events.ts`: `createPageEvents(deps: PageEventsDeps): PageEvents`: `{ onEvent, onMirror, adBreaks }`, what the page does with a
  `WorkerEvent`. `reload-player` is handed to `reload` (`handleReloadRequest`, which checks the channel itself) and
  leaves the banner; `ad-free-player` only goes to the mirror. Every other event of a break the page follows goes to the
  mirror (`createPbypMirror`), updates the banner and hides or shows Twitch's ad notice (`hidesTwitchAdUi`,
  `hidesPrerollUi`). Events of a channel the page does not show are left out (see Invariants). A notice with `small`
  (about the small picture-by-picture player) changes nothing, except that a small `ad-start` still starts the break:
  it goes to the mirror and the ad UI hiders, not to the banner. `onMirror(on)` sets the banner to `PBYP_MIRROR_TEXT`,
  or back to the text of the last break event (removed after `ad-end`). The last `ad-free-player` of each channel is
  kept, even while the page does not show it, until the next `ad-start` or `ad-end`: a break followed without its
  `ad-start` gives it to the mirror (`available: false` if none came). `adBreaks()` counts the `ad-start` events taken.
- `worker-hook.ts`:
  - `interface WorkerHookOptions { config; workerCode; getHeaders; onEvent; log; later? }`: `later` defaults to
    `setTimeout`.
  - `interface WorkerHook { broadcastHeaders(headers: GqlHeaders): void }`.
  - `WORKER_BLOB_TTL_MS = 10_000`: how long the patched worker's blob URL lives before it is revoked.
  - `isTwitchWorkerUrl(url: string): boolean`: true for `blob:` URLs whose origin host is `twitch.tv` or a subdomain.
  - `buildWorkerSource(config, workerCode, originalSource): string`: sets `globalThis.__ADSWAP_CONFIG__` to the JSON
    config, then concatenates the worker code and the original worker source.
  - `hookWorkerConstructor(win, options): WorkerHook`: replaces `win.Worker` with a subclass that patches Twitch
    player workers.
  - `takeWorkerMessage(data): WorkerEvent | null`: records a `log` line or a `capture` playlist, and returns the
    message if it is an event. Shared with `page-playlists.ts`.
- `page-playlists.ts`: `hookPagePlaylists(win, options): PagePlaylists`: runs the worker's fetch hook
  (`installWorkerHook`) on the page, for Twitch's hls.js player (its flag `hlsjs_playback_adapter`), which loads its
  playlists with the page's `fetch` and not in a worker. `sendHeaders(headers)` gives the hook the GQL headers.
- `capture.ts`: `recordCapture(playlist: CapturedPlaylist)` adds a playlist the worker captured (`config.capture`) to
  `globalThis.__adswapCapture`, which keeps the newest `MAX_KEPT_CAPTURES` (240) from every worker.
  `isCapturedPlaylist(data)` checks the shape of what the worker sent. `worker-hook.ts` records each `capture` message
  this way; it is not a `WorkerEvent`, so `onEvent` never sees it.
- `gql-headers.ts`:
  - `captureGqlHeaders(win, onChange, sendAuthorization = false): () => GqlHeaders`: wraps `win.fetch` to record
    headers of requests to `gql.twitch.tv/gql`; returns a getter for a copy of the captured headers. A request counts
    by its parsed host (`gql.twitch.tv`) and path (`/gql`), not by text in its URL. Headers are read from
    `init.headers` when present, otherwise from the `Request` input; `onChange` is called only when a captured value
    changes. `install.ts` passes `config.sendAuthorization`.
  - `updateHeaders(target: GqlHeaders, headers: Headers, sendAuthorization = false): boolean`: copies the non-empty
    `GQL_HEADER_NAMES` values into `target`; returns true if any value changed. `Authorization` (the login token) is
    skipped unless `sendAuthorization` is true, so it is not held or posted to workers when no request would carry it.
    A header missing from a request is left as it was, because not every GQL request carries every header: captured
    values are updated but never removed (for example `Authorization`, when captured, stays after a logout until the
    page is reloaded).
- `banner.ts`:
  - `bannerText(event: NoticeEvent): string | null`: banner text per event; `null` for `ad-end` and
    `reload-player`.
  - `createBanner(doc: Document): (text: string | null) => void`: shows, updates or removes the notice. If no player
    element exists the text is not shown; if the player removed the notice, the next event creates a new one.
  - `TWITCH_AD_UI_CSS`: hides Twitch's ad notice (`[data-a-target="video-ad-label"]`, its parent `div` and
    `[data-a-target="video-ad-countdown"]`), and the ad's "Learn more" button (the lone button of a block that follows the
    notice's in `.video-player__overlay`: only its translated label names it), and the "Ad ⓘ" button at the top right of the video (the
    lone button of a block that follows the notice's under the same parent: it has no name either).
  - `hidesTwitchAdUi(event: NoticeEvent): boolean | null`: true on `ad-swapped` (an ad-free stream plays, but Twitch
    still counts down its ad), false on `ad-start`, `ad-stripped`, `ad-shown` and `ad-end`, null on `reload-player`.
  - `createTwitchAdUiHider(doc: Document, css = TWITCH_AD_UI_CSS): (hide: boolean) => void`: adds one `<style>` with
    `css` to `doc.head` (or the root element), removes it to show the notice again. Applied whatever `showBanner` is.
  - `TWITCH_PREROLL_UI_CSS`: `TWITCH_AD_UI_CSS` plus `.picture-by-picture-player`, hidden after a pre-roll swap.
  - `hidesPrerollUi(event: NoticeEvent): boolean | null`: true on `ad-swapped` with `preroll`, false on `ad-start`,
    null otherwise: the pre-roll UI stays hidden past `ad-end`, as Twitch may keep it up after the break.
  - `TWITCH_DISPLAY_AD_CSS`: hides Twitch's display ads on the player (`[data-test-selector="sda-wrapper"]`,
    `.stream-display-ad__wrapper`), e.g. the Turbo upsell band under the video. They show up with no ad break, even
    on a channel the player just moved to, and a player reload does not remove them. It also gives the video the whole
    player back: Twitch shrinks and shifts it to make room for them (`video-player--stream-display-ad_*` classes,
    reset to `inset: 0`, full size, no transform).
  - `hideTwitchDisplayAds(doc: Document): void`: adds one `<style>` with `TWITCH_DISPLAY_AD_CSS` to `doc.head` (or
    the root element), for good, at startup, whatever `showBanner` is.
- `pbyp-mirror.ts`: during a pre-roll the worker leaves in whole (no ad-free source), Twitch can play the live in a
  small picture-by-picture player (`PBYP_VIDEO_SELECTOR`) in the chat column. Its video is shown over the main one.
  - `pbypMirrorAction(event)`: `start` on `ad-shown`, `stop` on `ad-start` / `ad-swapped` / `ad-stripped` /
    `reload-player`, `end` on `ad-end`, `clean` / `ads` on `ad-free-player` with `available` true / false.
    The small player is mirrored only after a `clean` (forgotten on `ad-start` and `ad-end`; a mirror already up stays): an `ads` removes the mirror and keeps it
    armed, and the next `clean` mirrors it again, so the small player's own ad is never shown over the main one.
  - `createPbypMirror(doc, log, onMirror?)`: returns the event handler. Once started it checks the page every 250 ms:
    when the small player plays (not paused, `videoWidth` > 0, `readyState` >= 2) it inserts a `<video>` with its
    `captureStream()` (or `mozCaptureStream()` where `captureStream` is missing; sound included) right after the main video (`MAIN_VIDEO_SELECTOR`), under Twitch's controls,
    hides the small player with `PBYP_HIDDEN_CSS` and silences the main video through a Web Audio gain node at 0, so
    Twitch's volume and mute stay free and the overlay follows them (`volumechange`). If Web Audio is not running (no
    user gesture yet) it mutes the main video instead and turns an unmute into an unmute of the overlay (Twitch then
    shows the player muted, volume at 0); at the user's first `pointerdown` / `keydown` on the page it starts Web Audio
    in that gesture, moves to the gain node and gives the main video the overlay's mute back. The mirror
    is removed when the small player stops or is replaced, when the main video is replaced or the overlay is detached,
    on `stop`, 15 s after `end`, or 10 min after `start`. After a removal it stays armed and mirrors again at the next
    check, unless the small player closed, which disarms it.
    `onMirror(true / false)` reports it shown and removed.
    The handler and the check never throw: an error is logged as `picture-by-picture mirror failed:`, whatever was put
    up is taken down, and the mirror disarms until the next `start`.
  - `PBYP_HIDDEN_CSS`: the small player at opacity 0, without pointer events, out of the flow (`position: absolute`,
    full width, `z-index: -1`) so the chat takes its room back. Never `display: none`, zero size or off screen: its
    video must keep playing.

- `video-ads.ts`: Twitch can play an ad in a `<video>` of its own, outside the player's playlist (beside the player or
  above the chat), which the worker never sees.
  - `isAdVideoUrl(url)`: true for a URL on `media-amazon.com` or a subdomain.
  - `isAdLabel(label)`: true for `video advertisement` or a label starting with `this advertisement` (trimmed, case
    ignored).
  - `videoSources(video)`: `currentSrc`, the `src` attribute and the `src` of the `<source>` children, empty ones
    dropped.
  - `isSeparateAdVideo(video, doc)`: true if a source is on the ad host; otherwise only for a video that is not the
    main one (`MAIN_VIDEO_SELECTOR`), with a source that is neither `blob:` nor on a Twitch host (`twitch.tv`,
    `ttvnw.net`, `twitchcdn.net`, `jtvnw.net`), and an ad label in `aria-label` or in an element named by
    `aria-labelledby`.
  - `hideSeparateVideoAds(doc, log)`: checks every `<video>` at once and every 500 ms. An ad is marked with
    `AD_VIDEO_ATTRIBUTE` (`muted` if AdSwap muted it, `hidden` if it was muted already), and at every check hidden
    (inline `display: none !important`), muted and paused. A marked video that no longer plays an ad (Twitch reuses
    elements) loses the mark and the inline `display`, and is unmuted only if AdSwap muted it. A video that
    throws is logged (`could not check a video:`) and skipped, so the others are still checked. Returns the check.

- `player.ts`:
  - `findStateNode(root, match): Record<string, any> | null`: depth-first search (children before siblings) of a
    React fiber tree for a `stateNode` object that `match` accepts.
  - `reloadPlayer(doc: Document, log: Logger, { force = false } = {}): boolean`: finds the React root fiber on `#root`
    (`_reactRootContainer._internalRoot.current`, else the `__reactContainer*` key), the player
    (`setPlayerActive` and `props.mediaPlayerInstance`, then its `playerInstance` if any) and the player state
    (`setSrc` and `setInitialPlaybackSettings`), then calls
    `setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true })` and `play()`. Returns true if a reload
    started.
  - `reloadIfAdUiUp(doc: Document, log: Logger): boolean` (called `AD_UI_CHECK_MS` = 5 s after an ad cut short):
    calls `reloadPlayer(doc, log)` only if Twitch's ad label (`[data-a-target="video-ad-label"]`) is still in the page,
    hidden by CSS or not, and logs either way. Returns true if a reload started.
  - `playsChannel(channel, href): boolean`: true if `href` names `channel` (its `channel` query parameter, or the
    channel of its path, read as in `namesOtherChannel`, case ignored).
  - `namesOtherChannel(channel, href): boolean`: true if `href` names a channel other than `channel`: its `channel`
    query parameter, else the channel of its path: the first segment after any `popout`, `moderator`, `embed` and `u`
    (the dashboard's `/u/<login>/...` and `/popout/u/<login>/...`), so the first segment of a channel page. The front page and the pages in `NOT_CHANNEL_PATHS` (`/directory`, `/following`, `/search`,
    `/team`, ...) name no channel: the front page carousel, a team page's player and the mini-player there can show
    any channel.
  - `handleReloadRequest(event, page: ReloadPage): void` carries out a `reload-player` event. `ReloadPage` gives the
    document, the logger, and getters for `location.href`, `document.hidden`, the times of the last `pointerdown` / `keydown` inputs and pauses
    and the number of `ad-start` taken (`adBreaks`), plus a `setTimeout`. Without `stalledSince` it calls `reloadPlayer`, unless
    the page names another channel (`namesOtherChannel`, logged as `reload for another channel left alone:`); with
    `ifAdUi` it calls `reloadIfAdUiUp` after `AD_UI_CHECK_MS`, unless an `ad-start` was taken in between or the page now
    names another channel; with `stalledSince` it calls `reloadPlayer(doc, log, { force: true })` only if
    `shouldRecoverStall` accepts it.
  - `shouldRecoverStall(channel, stalledSince, href, userInputs, pageHidden): boolean`: true if `href` plays
    `channel` (`playsChannel`), `pageHidden` is false (in a background
    tab the player stops by itself, and a fresh one stops again after one playlist: reloading it would loop) and
    none of `userInputs` is between 1 s before and 3 s after `stalledSince` (a user input or pause then means the
    user paused the player, whatever they did later).
  - `createInputLog(now?): InputLog`: `record(event)` keeps the time of an input for `USER_INPUT_KEPT_MS` (60 s), and
    `times()` gives them. Keys typed in a text field (the chat) are left out: they do not pause the player. A `pause`
    event is kept only from the main video (`MAIN_VIDEO_SELECTOR`), not ended, with data to go on (`readyState` >= 3):
    that pause needs no page input (media key, headset, picture-in-picture window). A stuck player reports itself
    paused too, but has run out of data or ended. A pause while the video buffers is not kept.
  - `listenForInputs(doc, inputs)`: capture-phase passive `pointerdown`, `keydown` and `pause` listeners on `doc`
    (media events do not bubble).

## Invariants

- `installAdSwap` installs at most once per page (`__twitchAdSwapInstalled` flag) and only on `twitch.tv` hosts.
- A UI setup step or the GQL header capture that throws never stops `installAdSwap`: the `Worker` hook is always installed.
- The page has one banner, one set of ad UI hiders and one mirror for all its players. Only the events of a channel the
  page can be showing drive them (`showsChannel`, that is not `namesOtherChannel`): another channel's player (a preview,
  one being closed) changes nothing. A break is followed from the first event taken for its channel, its `ad-start` or, when
  the user came to the channel in the middle of it, a later one. The `ad-end` of a followed break is always taken, even if
  the user has left the channel, but it leaves the banner, the ad UI and the mirror alone while another channel the page
  shows is in a break.
- Only workers created from a Twitch `blob:` URL are patched. If the blob cannot be read or the patched source cannot
  be turned into a blob URL, a warning is logged and the original worker starts unpatched.
- The replacement `Worker` is installed with `Object.defineProperty(win, 'Worker', { configurable: false, ... })` and
  a no-op setter, so later code cannot restore the original constructor. If another script locked `Worker` first,
  a plain assignment is tried. If that fails too, `Worker` is left alone, one warning is logged, and the page goes on
  without filtering.
- The worker `message` listener is registered in the constructor, before Twitch's listener, and stops propagation of
  any message with a string `__adswap` field, so AdSwap events never reach Twitch code. Only messages accepted by
  `isWorkerEvent` are passed to `onEvent`. A `log` message's `line` goes to `recordLogLine` (into
  `globalThis.__adswapLog`, with the page's own debug lines) and a `capture` message's playlist to `recordCapture`;
  other AdSwap messages are dropped. Each patched worker tracks the channels
  with a break in progress (from `ad-start` / `ad-swapped` / `ad-stripped` / `ad-shown` to `ad-end`; `ad-free-player` and `reload-player` change nothing); when it is terminated,
  `onEvent` receives an `ad-end` for each of them, so the banner never outlives its worker. A channel
  that another live patched worker still has in a break gets no `ad-end`: on a player reload the new worker starts
  before the old one is terminated. A worker that goes away without `terminate()` keeps its channels, and can hold back that `ad-end`: this assumes Twitch's player terminates every worker it drops. An error thrown by
  `onEvent` is logged (`could not handle a worker event:`) and goes no further: never into Twitch's message dispatch
  or its `terminate()`.
- Captured headers are sent to a new patched worker only if at least one is known, and broadcast to all live patched
  workers whenever they change. Workers whose `postMessage` throws, or that are terminated, are dropped from the set.
- The `fetch` wrapper in `captureGqlHeaders` never throws into the site: header capture errors are swallowed and the
  original `fetch` is always called with the same `this`, input and init.
- `hookPagePlaylists` installs the worker's hook once, at the first live master playlist the page asks for itself; until
  then every request goes on as it was. After it, only `.m3u8` requests go through the hook. A failed install is logged,
  not tried again, and leaves the page's `fetch` in charge. The hook's own requests use the `fetch` from before
  `captureGqlHeaders`, or the made-up device of a backup token would be taken for the viewer's. A `Response` the hook
  made gets the URL it was asked for: hls.js reads it. A request aborted meanwhile is rejected, its signal being in `init` or in a `Request`. An error thrown by
  `onEvent` is logged.
- `hookPagePlaylists` remembers the media playlist URLs of the live masters the page loads. A new master forgets
  those of the masters gone for `GONE_MS` ([`../worker/hook.ts`](../worker/hook.ts), 30 min): neither loaded nor asked
  for one of their media playlists since. All the URLs of a master are kept together.
- While the page loads the media playlists of a live (one in the last `PAGE_PLAYER_MS`, 30 s), the main player is the hls.js one and the workers only have the small
  picture-by-picture player: their events are left out (`workerEvents`), or its stall would reload the main player. An `ad-end` is still passed on if
  the start of its break was.
  The small player's own playlists are still filtered, but the mirror does not run.
- On the page every hls.js player shares one hook, so a master playlist of another channel ends the break in progress only
  if the page can be showing that channel (`showsChannel`): a preview does not. There is no `terminate()` to end a break
  whose player is gone: the hook's stall watchdog does it, after about 32 s.
- With `config.showBanner` false, no banner is shown. Twitch's ad notice, its display ads and the picture-by-picture
  mirror are handled whatever `showBanner` is, and so are separate ad videos.
- `reloadPlayer` never throws: it returns false when the root, player or state cannot be found, when the player is
  paused (`isPaused()` or `core.paused`) and `force` is not set (logged as `reload skipped: player paused`), or when
  Twitch code throws (logged as `reload failed:`).

## Side Effects

- Replaces `globalThis.Worker` (non-configurable) and wraps `globalThis.fetch` twice (`gql-headers.ts`,
  `page-playlists.ts`). Sets
  `globalThis.__twitchAdSwapInstalled`.
- Capture-phase passive `pointerdown`, `keydown` and `pause` listeners on `document`, to tell a pause by the user
  from a stalled player (`listenForInputs`, called by `install.ts`).
- Synchronous `XMLHttpRequest` `GET` of the worker's `blob:` URL, and `URL.createObjectURL` for the patched worker
  source (`worker-hook.ts`). That blob URL is revoked `WORKER_BLOB_TTL_MS` (10 s) after the worker is created.
- Posts `HeadersMessage` (`{ __adswap: 'headers', headers }`) to patched workers.
- DOM: appends a styled `div` to `.video-player__container, .video-player` during ad breaks and removes it on
  `ad-end` (`banner.ts`). When the picture-by-picture mirror stops, which a `reload-player` makes it do too, it goes
  back to the text of the last break event.
- DOM: a `<style>` added at startup hides Twitch's display ads on the player for good (`hideTwitchDisplayAds`).
- DOM and media: separate ad `<video>` elements get `data-adswap-ad-video` and an inline `display: none !important`,
  and are muted and paused, every 500 ms for the life of the page (`video-ads.ts`). Logged once per video
  (`separate video ad hidden`, `video no longer an ad: shown again`), with no URL.
- DOM and audio, during a pre-roll left in whole with a picture-by-picture player: an overlay `<video>` after the main
  video, a `<style>` hiding the small player, and the main video routed for good through a Web Audio gain node, at 0
  while mirrored and 1 otherwise (`pbyp-mirror.ts`). When the browser suspends that Web Audio context, it is started
  again at once, or at the user's next `pointerdown` / `keydown` (capture listeners on `document`, removed once it
  runs), so the main video is not left silent.
- Twitch player: `setSrc(...)` and `play()` on Twitch's React components, which makes the player fetch a new access
  token and master playlist (`player.ts`).
- Console: every message carries the UTC time (`logTime()`) after its prefix. `console.info` on ad start (with the script version) and end, `console.warn` when a worker cannot be read and for the first error of each kind that AdSwap did not expect (`reportError` in [`../log.ts`](../log.ts)), debug logs (on in dev builds, or with `localStorage.adswapDebug = '1'`) via
  `createLogger('[AdSwap]', config.debug)` (`player worker hooked`). With `localStorage.adswapCapture = '1'`, a
  `console.info` at startup says playlists are being captured.
- Memory: with `capture` on, `globalThis.__adswapCapture` holds the captured playlists (`capture.ts`). With debug on,
  `globalThis.__adswapLog` holds the last 3000 log lines of the page and its workers.
- Pre-roll cut short (`ad-swapped` with `preroll`, `prerollSwap`): Twitch's ad UI and the
  picture-by-picture player are hidden by a second style (`TWITCH_PREROLL_UI_CSS`, `hidesPrerollUi`) until the next
  `ad-start`, since Twitch keeps its pre-roll UI up to the length of the ad.

## Verification

- Run: `npm test` (page tests are `test/page.test.ts`, `test/page-events.test.ts`, `test/worker-page.test.ts` (the
  worker hook's real events on the page's handlers), `test/page-hooks.test.ts`, `test/capture.test.ts`,
  `test/pbyp-mirror.test.ts`, `test/player.test.ts`, `test/video-ads.test.ts`, `test/banner.test.ts` (`createBanner`)
  and `test/install.test.ts` (the wiring of `installAdSwap`))
