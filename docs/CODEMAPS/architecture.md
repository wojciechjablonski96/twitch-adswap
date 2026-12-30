<!-- Generated: 2026-12-22 | Files scanned: 34 | Token estimate: ~670 -->

# Architecture

Browser-only app: two esbuild bundles, no server, no database. Rules and whys are in each directory's `README.md`.

```
twitch.tv page (page bundle)                 Twitch's player Web Worker (worker bundle)
src/page/main.ts -> install.ts               src/worker/main.ts
  hookWorkerConstructor --config + code-->     installWorkerHook: replaces fetch
  captureGqlHeaders ------headers-------->       |- backup.ts    ad-free streams (GQL, usher)
  onEvent <----WorkerEvent, log, capture--       |- playlist.ts  pure HLS helpers
   |- banner, Twitch ad UI hiders                `- capture.ts   playlists around a break
   |- pbyp-mirror (small player over the main)
   `- handleReloadRequest --> Twitch's React player
```

## Import Graph

```
page/main    -> config install
page/install -> config log banner events gql-headers page-playlists pbyp-mirror player video-ads worker-hook worker/hook
page/worker-hook -> config log messages capture      page/video-ads -> log pbyp-mirror
page/events  -> log messages banner pbyp-mirror
worker/main  -> config messages hook                 worker/hook   -> config log messages backup capture playlist
worker/backup -> config log messages playlist        scripts/canary -> config worker/backup worker/playlist
scripts/dev  -> build -> icon zip
```

`src/page/install.ts` also imports `worker/hook`, to run it on the page for Twitch's hls.js player. `src/worker` never
imports `src/page`. They share `src/config.ts`, `src/log.ts`, `src/messages.ts`.

## Build (`scripts/build.ts`)

```
worker/main.ts -> bundle -> string __WORKER_CODE__ -> page/main.ts -> bundle
  readable -> twitch-adswap.user.js, extension-{chrome,firefox}/ + .zip
  minified -> twitch-adswap-ublock.js
```

Editions: release, `--dev` (debug on), `--beta <n>` (version `<version>.<n>`).

## Tests

| Source                                             | Test file                            |
| -------------------------------------------------- | ------------------------------------ |
| `worker/hook.ts`, `worker/backup.ts`               | `worker-hook.test.ts`                |
| `worker/playlist.ts`                               | `playlist.test.ts`                   |
| `worker/capture.ts`, `page/capture.ts`             | `capture.test.ts`                    |
| `page/worker-hook.ts`, `page/gql-headers.ts`       | `page-hooks.test.ts`, `page.test.ts` |
| `page/page-playlists.ts`                           | `page-playlists.test.ts`             |
| `page/events.ts`                                   | `page-events.test.ts`                |
| worker hook's events on the page's handlers        | `worker-page.test.ts`                |
| `page/banner.ts`, `log.ts`                         | `page.test.ts`                       |
| `page/install.ts`                                  | `install.test.ts`                    |
| `createBanner` of `page/banner.ts`                 | `banner.test.ts`                     |
| `page/player.ts`, `pbyp-mirror.ts`, `video-ads.ts` | same name `.test.ts`                 |
| `scripts/{build,canary,icon,zip}.ts`               | same name `.test.ts`                 |

Fakes: `fakeScope`, `fakeTwitchFetch` in `test/fixtures.ts`. Not tested: both `main.ts`, `scripts/dev.ts`.
