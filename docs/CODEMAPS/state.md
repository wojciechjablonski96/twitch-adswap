<!-- Generated: 2026-12-22 | Files scanned: 34 | Token estimate: ~660 -->

# State and Messages

In memory only. Nothing is saved: `localStorage` is only read.

## Worker State (`src/worker/hook.ts`)

```
channels: Map<channel, ChannelState>
  ChannelState    one per channel, outlives reloads
    info: StreamInfo { variants, backupVariants, lastGoodPlayer, inAd }
    players: mainTypeSeen (to tell the small player)
    break:   adBreak, breakStartedAt, breakEndedAt, swappedPlayer, bystanderRefreshes, adFreePlayer
    quality: avcMaster, useAvcMaster, restoredAt, failedRestores
    stall:   lastFetch, watchdog, pending, stallReloads
    masters: MasterPlaylist[]
  MasterPlaylist  one per player (each master fetch), with its token's playerType
    source:  backup, backupHeight, borrowed, sequence
    ads:     hadAds, adBreak, adsShown, adCut, noAdFreeAt
    hold:    lastLiveSegment, heldSince, holding
    reload:  reloadAsked, reloadAsks
masterByMediaUrl: Map<variant URL, { channel, master }>
```

Players not seen for 30 min are dropped by `forgetGone`.

## Messages (`src/messages.ts`)

All carry `__adswap`, and are stopped before Twitch's listeners.

| Direction      | Type                                  | Payload                                       |
| -------------- | ------------------------------------- | --------------------------------------------- |
| page -> worker | `headers`                             | `GqlHeaders`                                  |
| worker -> page | `ad-start`, `ad-stripped`, `ad-shown` | `channel`, `small?`                           |
| worker -> page | `ad-end`                              | `channel`                                     |
| worker -> page | `ad-swapped`                          | `channel`, `playerType`, `preroll?`, `small?` |
| worker -> page | `ad-free-player`                      | `channel`, `available`                        |
| worker -> page | `reload-player`                       | `channel`, `stalledSince?`, `ifAdUi?`         |
| worker -> page | `log` (debug)                         | `line`                                        |
| worker -> page | `capture`                             | `CapturedPlaylist`                            |

A new `WorkerEvent` must also be added to `WORKER_EVENT_TYPES`, or the page drops it.

## Config (`src/config.ts`)

`Config` goes into the worker source as JSON (`__ADSWAP_CONFIG__`).

| `localStorage` key  | Value | Effect            |
| ------------------- | ----- | ----------------- |
| `adswapDebug`       | `1`   | `debug` on        |
| `adswapPrerollSwap` | `0`   | `prerollSwap` off |
| `adswapCapture`     | `1`   | `capture` on      |

## Page Globals

`__twitchAdSwapInstalled`, `__adswapLog` (3000 lines), `__adswapCapture` (240 playlists)
