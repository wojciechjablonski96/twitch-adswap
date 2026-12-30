# scripts

## Overview

Node build tooling, run directly as TypeScript by Node 24 (`npm run build`, `npm run dev`). `build.ts` bundles `src/`
with esbuild into the userscript, the uBlock Origin resource and the Chrome and Firefox extensions; `zip.ts` packs the
extensions; `icon.ts` draws the logo; `dev.ts` rebuilds on change and serves the output locally; `canary.ts` checks
that Twitch still answers the worker's requests as expected.

## Interface

- `build.ts`:
  - Constants: `DIST_DIR` (`<repo>/dist`), `USERSCRIPT_FILE = 'twitch-adswap.user.js'`,
    `UBLOCK_FILE = 'twitch-adswap-ublock.js'`, `UBLOCK_RESOURCE = 'twitch-adswap.js'`, `UBLOCK_ALIAS = 'tas.js'`.
  - Extension constants: `BROWSERS = ['chrome', 'firefox']` (`type Browser`), `extensionZip(browser)`
    (`twitch-adswap-<browser>.zip`), `extensionDir(browser)` (`extension-<browser>`),
    `EXTENSION_SCRIPT = 'twitch-adswap.js'`, `extensionIcon(size)` (`icons/<size>.png`), `GECKO_ID`,
    `FIREFOX_MIN_VERSION = '140.0'`, `EXTENSION_DESCRIPTION`.
  - `interface PackageJson { version; description; license; homepage; bugs }`: the fields of `package.json` read.
  - `interface BuildOptions { dev?: boolean; beta?: number }`.
  - `interface Edition { name; userscriptName; version; downloads }` and `edition(pkg, options): Edition`: what tells the release, dev
    and beta builds apart. `name` is the extensions' name, `userscriptName` the userscript's `@name`. `BETA_TAG` (`beta`) is the GitHub pre-release of the beta builds.
  - `USERSCRIPT_ICON_SIZE` (64).
  - `interface BuildResult { userscript; ublock; extensions; workerCode }`, where `extensions` is
    `Record<Browser, Record<string, string | Uint8Array>>`: it maps each browser to its files
    (`manifest.json`, `twitch-adswap.js`, `icons/<size>.png`).
  - `build(options?: BuildOptions): Promise<BuildResult>`: bundles `src/worker/main.ts` (unminified and minified),
    then bundles `src/page/main.ts` with `__WORKER_CODE__` set to the worker code, `__DEBUG__` set to `dev` (read by
    [`../src/config.ts`](../src/config.ts)) and `__VERSION__` set to the edition's version (logged by
    [`../src/page/install.ts`](../src/page/install.ts)).
  - `userscriptHeader(pkg, ed: Edition): string`: the `// ==UserScript==` block built from `package.json`.
  - `ublockResource(code: string): string`: wraps code as a uBO resource (`/// twitch-adswap.js`, `/// alias tas.js`).
  - `extensionManifest(pkg, browser: Browser, ed: Edition)`: the Manifest V3 object of one extension.
  - `writeDist(result: BuildResult): Promise<void>`: writes the scripts, the extension zips and the unpacked extension
    folders to `DIST_DIR` (used by the CLI and `dev.ts`).
  - CLI: `node scripts/build.ts [--dev | --beta <n>]` builds and writes `dist/`.
- `icon.ts`: `ICON_SIZES = [16, 32, 48, 128]`, `iconPixels(size): Uint8Array` (RGBA), `iconPng(size): Buffer`, and
  `ICON_SVG`, the same logo as SVG. `assets/logo.svg` (shown in the README) must equal `ICON_SVG`: rewrite it from
  `ICON_SVG` when the drawing changes.
- `zip.ts`: `zip(files: Record<string, string | Uint8Array>): Buffer`, a deflate ZIP of the files in the order given.
- `dev.ts` (CLI only, no exports): `npm run dev`.
- `canary.ts`:
  - `SITE_PLAYER` (`site`/`web`, the stream ads are stitched into), `MAX_CHANNELS = 3`.
  - `type Level = 'ok' | 'warn' | 'fail'`, `interface Check { level; message }`,
    `interface CanaryDeps { fetch; config?; channels? }`.
  - `masterUrl(channel)`: the usher master playlist URL of a channel.
  - `topChannels(fetch, clientId): Promise<string[]>`: logins of the top live channels (public GQL `streams`).
  - `segments(text)`: `{ total, live }`, the `#EXTINF` lines of a media playlist and those titled `live`.
  - `checkChannel(channel, fetch, config, errors = []): Promise<Check[] | null>`: fetches the media playlist of `SITE_PLAYER`
    and of every backup player type through the worker's `createBackupFinder` (`fetchBackupPlaylist`, so the
    playlists are checked with their `twitch-maf-ad` ranges already removed); null if the site's cannot be fetched
    or has no segment. The lines the finder logged are added to `errors`.
    `fail` when a site variant has no height, a player has no media playlist (or one with no segment), or segments not
    titled `live` match no ad marker; `warn` when the site stream has no ad (detection not exercised), when it has ads
    and no backup is ad-free, and for each line the finder logged; `ok` otherwise.
  - `runCanary(deps): Promise<Check[]>`: every check, on `channels` (default `topChannels`, listed once for all the
    checks, with a second try). `checkChannel` until one is playable, at most `MAX_CHANNELS`; if none is, `fail`, with a
    `warn` for each line the finder logged. Then `checkIvsRoute`. `fail` too when the live channels cannot be listed.
  - `checkIvsRoute(fetch, clientId, channels): Promise<Check[]>`: fails if Twitch gives any of the channels a playlist on
    its new playback route (its flag `web-ivs-playback`), whose address the worker does not know; warns if it cannot tell,
    as when no live channel is listed. It takes the first `MAX_IVS_CHANNELS` (15, Twitch's limit) it is given.
  - `report(checks): string`: the checks as a Markdown list.
  - CLI: `node scripts/canary.ts [channel...]` (`npm run canary`) prints the report, appends it to
    `$GITHUB_STEP_SUMMARY` if set, and exits 1 if a check failed.

## Invariants

- The userscript is unminified (readable for script stores) and embeds the unminified worker; the uBO resource is
  minified and embeds the minified worker.
- esbuild options: `format: 'iife'`, `target: 'es2020'`, `bundle: true`, `write: false`, `charset: 'utf8'` (non-ASCII
  text such as `…` is kept as is), `legalComments: 'none'`.
- Userscript header always has `@match *://*.twitch.tv/*`, `@run-at document-start`, `@inject-into page`,
  `@grant none`, and `@icon`: the logo as a 64 px PNG data URI (`USERSCRIPT_ICON_SIZE`), so no hosting is needed.
  Release builds add `@updateURL` / `@downloadURL` pointing to the latest GitHub release; dev builds are
  named `Twitch AdSwap (dev)` and omit them. Beta builds (`beta: n`, a whole number that only grows: CI's run
  number) are named `Twitch AdSwap (beta)`, have version `<package version>.<n>` (above that release, below the
  next one, and valid in an extension manifest), and point the URLs to the `beta` pre-release
  (`releases/download/beta/`). The version shown in the page log is the build's version.
- The userscript stays `Twitch AdSwap` while the extensions are `AdSwap for Twitch`: script managers identify a script by
  `@name` and `@namespace`, so a new name could stop its updates or install a second copy.
- The extensions run the same readable page code as the userscript, as one content script: `matches`
  `*://*.twitch.tv/*`, `run_at: 'document_start'`, `world: 'MAIN'`, `all_frames: true`; no `permissions` or
  `host_permissions`. Only the Firefox manifest has `browser_specific_settings.gecko` (fixed id, minimum version,
  `data_collection_permissions: { required: ['none'] }`). Dev builds are named `AdSwap for Twitch (dev)`, beta builds
  `AdSwap for Twitch (beta)` with the beta version.
- `zip` gives every entry the same fixed date (1980-01-01), so the same files always give the same bytes.
- `ublockResource` throws if the code contains a `{{N}}` scriptlet placeholder, and removes blank lines, because uBO
  ends a resource at the first blank line.
- `dev.ts` serves only `/twitch-adswap.user.js` and `/twitch-adswap-ublock.js`; any other path returns 404. It serves
  whatever is in `dist/`, so files from an earlier build are served until a rebuild replaces them, including after a
  failed rebuild; 503 is returned only when the file does not exist.

## Side Effects

- `build.ts`: reads `package.json`; `writeDist` creates `dist/` and writes `dist/twitch-adswap.user.js`,
  `dist/twitch-adswap-ublock.js`, `dist/twitch-adswap-<browser>.zip`, and replaces `dist/extension-<browser>/`.
- `canary.ts` (CLI): requests to `gql.twitch.tv` (top streams, access tokens), usher and the playlist hosts, with
  the public Client-ID only: no login and none of the site's headers. Appends to `$GITHUB_STEP_SUMMARY` if set.
- `dev.ts`: starts watching `src/` recursively and starts an HTTP server on `127.0.0.1` at `PORT` (default `8787`,
  `Cache-Control: no-store`), then runs a first build. Until that build finishes, the server returns the files of an
  earlier build, or 503 if there are none. Every change in `src/` rebuilds with `dev: true` (100 ms debounce) and
  writes `dist/`; a build is logged (`[dev] built in <n> ms`, or `[dev] build failed:`, and the server keeps
  running). Every request is logged as `[dev] <time> <method> <url> (<user-agent>)`.

## Verification

- Run: `npm test` (build tests are in `test/build.test.ts`, ZIP tests in `test/zip.test.ts`, logo
  tests in `test/icon.test.ts`, canary tests in `test/canary.test.ts`); `npm run canary` against live Twitch
