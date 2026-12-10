# scripts

## Overview

Node build tooling, run directly as TypeScript by Node 24 (`npm run build`, `npm run dev`). `build.ts` bundles `src/`
with esbuild into the userscript and the uBlock Origin resource; `dev.ts` rebuilds on change and serves the output
locally.

## Interface

- `build.ts`:
  - Constants: `DIST_DIR` (`<repo>/dist`), `USERSCRIPT_FILE = 'twitch-adswap.user.js'`,
    `UBLOCK_FILE = 'twitch-adswap-ublock.js'`, `UBLOCK_RESOURCE = 'twitch-adswap.js'`, `UBLOCK_ALIAS = 'tas.js'`.
  - `interface BuildOptions { dev?: boolean }`.
  - `interface BuildResult { userscript: string; ublock: string; workerCode: string }`.
  - `build(options?: BuildOptions): Promise<BuildResult>`: bundles `src/worker/main.ts` (unminified and minified),
    then bundles `src/page/main.ts` with `__WORKER_CODE__` set to the worker code and `__DEBUG__` set to `dev`.
  - `userscriptHeader(pkg, dev: boolean): string`: the `// ==UserScript==` block built from `package.json`.
  - `ublockResource(code: string): string`: wraps code as a uBO resource (`/// twitch-adswap.js`, `/// alias tas.js`).
  - `writeDist(result: BuildResult): Promise<void>`: writes both files to `DIST_DIR`.
  - CLI: `node scripts/build.ts [--dev]` builds and writes `dist/`.
- `dev.ts` (CLI only, no exports): `npm run dev`.

## Invariants

- The userscript is unminified (readable for script stores) and embeds the unminified worker; the uBO resource is
  minified and embeds the minified worker.
- esbuild options: `format: 'iife'`, `target: 'es2020'`, `bundle: true`, `legalComments: 'none'`.
- Userscript header always has `@match *://*.twitch.tv/*`, `@run-at document-start`, `@inject-into page`,
  `@grant none`. Release builds add `@updateURL` / `@downloadURL` pointing to the latest GitHub release; dev builds are
  named `Twitch AdSwap (dev)` and omit them.
- `ublockResource` throws if the code contains a `{{N}}` scriptlet placeholder, and removes blank lines, because uBO
  ends a resource at the first blank line.
- `dev.ts` serves only `/twitch-adswap.user.js` and `/twitch-adswap-ublock.js`; any other path returns 404, and 503 is
  returned before the first successful build.

## Side Effects

- `build.ts`: reads `package.json`; creates `dist/` and writes `dist/twitch-adswap.user.js` and
  `dist/twitch-adswap-ublock.js` (`writeDist`, CLI only).
- `dev.ts`: watches `src/` recursively and rebuilds with `dev: true` (100 ms debounce); runs an HTTP server on
  `127.0.0.1` at `PORT` (default `8787`) with `Cache-Control: no-store`.

## Verification

- Run: `npm test` (build tests are in `test/build.test.ts`)
