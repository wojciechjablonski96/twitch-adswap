<!-- Generated: 2026-12-22 | Files scanned: 34 | Token estimate: ~660 -->

# Page (`src/page/`)

## Startup (`main.ts` -> `install.ts`)

`main.ts` calls `installAdSwap` with the real `window`, `document`, `location` and `localStorage`.

Runs once, on `twitch.tv` only. Each UI step runs in `guarded`, so one that fails does not stop the `Worker` hook.

```
config = DEFAULT_CONFIG + localStorage flags
createBanner, createTwitchAdUiHider (x2), hideTwitchDisplayAds, hideSeparateVideoAds, createPbypMirror
listenForInputs -> pointer, key and video pause times, for stall reloads
captureGqlHeaders (gql.twitch.tv/gql only; Authorization only with sendAuthorization)
  -> on change: broadcastHeaders to the workers
hookWorkerConstructor -> onEvent (createPageEvents)
```

## Worker Replacement (`worker-hook.ts`)

```
new Worker(blob: URL of twitch.tv) -> readBlobSync -> buildWorkerSource (config + our code + Twitch's code)
  -> new blob URL (revoked after 10 s) -> message listener added before Twitch's -> headers sent
terminate() mid-break -> ad-end, unless another live worker still has that break
```

## hls.js Player (`page-playlists.ts`)

```
page fetch of a live master -> installWorkerHook on the page, once -> .m3u8 requests go through it -> same onEvent
media URLs of a master not seen for GONE_MS are forgotten on the next master
```

## Event -> Effect (`events.ts`)

Only for a channel the page can be showing. A notice with `small` (the small picture-by-picture player) is left out,
except `ad-start`, which does all but the banner. When the mirror stops, the banner goes back to the last break text. The `ad-end` of a break it followed is always taken, but changes nothing while
another shown channel is in a break.

| Event            | Banner       | Twitch's ad notice | Pre-roll UI          | Mirror          |
| ---------------- | ------------ | ------------------ | -------------------- | --------------- |
| `ad-start`       | looking      | shown              | shown                | stop            |
| `ad-swapped`     | blocked      | hidden             | hidden, if `preroll` | stop            |
| `ad-stripped`    | may pause    | shown              | -                    | stop            |
| `ad-shown`       | the ad plays | shown              | -                    | start           |
| `ad-end`         | removed      | shown              | -                    | ends 15 s later |
| `ad-free-player` | -            | -                  | -                    | mirror on / off |
| `reload-player`  | -            | -                  | -                    | stop            |

## Player Reload (`player.ts`)

```
handleReloadRequest
  page names another channel -> ignored
  stalledSince -> shouldRecoverStall -> reloadPlayer(force)
  ifAdUi       -> after 5 s, reloadIfAdUiUp
  else         -> reloadPlayer: #root -> React fiber -> setSrc({ refreshAccessToken }) + play()
```

A paused player is not reloaded, unless forced. A stall reload is forced, but skipped after a user input or a pause
of a video that had data to play.

## Timers

- `video-ads.ts`: every 500 ms, for the life of the page
- `pbyp-mirror.ts`: every 250 ms, once started by `ad-shown`

## Key Files

- `pbyp-mirror.ts` (331 lines): small player's video over the main one, sound through Web Audio
- `player.ts` (258): React lookup, reload rules
- `worker-hook.ts` (169): `Worker` subclass
- `banner.ts` (119): banner, CSS that hides Twitch's ad UI
- `events.ts`: which events count, and what they do
- `install.ts`: the wiring of the page parts
- `main.ts`, `video-ads.ts` (104), `gql-headers.ts` (45), `capture.ts` (29)

Twitch selectors to check when its page changes: `banner.ts`, `pbyp-mirror.ts`, `player.ts`.
