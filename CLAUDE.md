# Project Instructions

AdSwap for Twitch: blocks Twitch stitched (HLS) ads by swapping ad playlists for an ad-free backup player's playlist.
One codebase ships as a userscript (Greasy Fork), a uBlock Origin scriptlet, and Chrome / Firefox (AMO) extensions.

## Tech Stack

- TypeScript, run directly by Node (type stripping, no compile step). `.nvmrc` and `engines` ask for Node 24.
- esbuild bundles into IIFEs (`target: es2020`). No runtime dependencies. Dev deps: esbuild, typescript, prettier, @types/node.
- Tests: `node:test` + `node:assert`, no framework. Twitch playlists and the worker scope are faked in `test/fixtures.ts`.
- CI: GitHub Actions (`ci.yml`: format, typecheck, coverage, build, SonarQube, release-please, beta pre-release;
  `canary.yml`: daily live check of Twitch's APIs).

## Build & Run

- Everything before pushing: `npm run check && npm run build` (format check + `tsc` + tests, then the build)
- Tests: `npm test` (`node --test test/*.test.ts`); coverage: `npm run test:coverage` (writes `coverage/lcov.info`)
- One test file: `node --test test/playlist.test.ts`; one test: add `--test-name-pattern="..."` before the file
- Dev: `npm run dev` rebuilds on change and serves `dist/` on `http://127.0.0.1:8787` (debug on, named "(dev)")
- Build: `npm run build` writes `dist/` (`twitch-adswap.user.js`, `twitch-adswap-ublock.js`, extension zips and folders)
- Live Twitch check: `npm run canary [channel...]` (needs network)
- Format: `npm run format`

## Project Structure

- `src/worker/` runs inside Twitch's player Web Worker: the `fetch` hook (`hook.ts`), the backup stream lookup
  (`backup.ts`), pure HLS helpers (`playlist.ts`).
- `src/page/` runs on the Twitch page: replaces `window.Worker` (`worker-hook.ts`), captures GQL headers, banner and
  ad UI hiding, separate video ads, the picture-by-picture mirror, player reloads.
- `src/config.ts`, `src/messages.ts`, `src/log.ts` are shared. Page and worker talk only through `__ADSWAP_CONFIG__`
  and `postMessage` messages carrying an `__adswap` discriminator.
- `scripts/` holds the build (`build.ts`), the zip/icon helpers, the dev server and the canary.
- Each of these directories has a `README.md` contract (Interface / Invariants / Side Effects). **Read the one of the
  code you change, and update it when behavior changes.**
- `docs/CODEMAPS/` has short maps of the code (architecture, worker, page, state, dependencies): start there to find
  your way. The directory `README.md` wins if they disagree.

## Flow

1. The page script replaces `Worker`; Twitch's player worker starts with the worker bundle prepended and the config set.
2. The worker's `fetch` hook sees master and media playlists. When a media playlist carries ad markers, it asks backup
   player types (`site`, `site-ios`, `embed`, `popout`, `autoplay`, `picture-by-picture`) for an ad-free playlist.
3. If none is clean it tries another player of the channel, then strips ad segments and holds the player, and finally
   leaves the ad in. It posts `WorkerEvent`s (`ad-start`, `ad-swapped`, `ad-end`, `reload-player`, ...) to the page,
   which updates the banner, hides Twitch's ad UI and reloads the player when asked.

## Worker Pitfalls

The whys are in `src/worker/README.md` (Invariants). Do not "simplify" these away:

- A fresh player or a fresh backup starts with a pre-roll of its own. So backups are kept from one break to the next,
  and player reloads are a last resort.
- Once a player is on a backup, it stays there: going back to the original stream mid-break leaves it stuck.
- Backups are H.264. An HEVC player is first reloaded on the H.264 variants, never given a backup directly.
- A channel can have several players at once (picture-by-picture, reloads). State is split between `ChannelState` and
  `MasterPlaylist` (one per player); an ad-free refresh from another player must not end the break.
- With no ad-free source, a fresh player (pre-roll) gets the ad at once; one already playing is held for up to
  `MAX_HOLD_MS` first.

## Code Style

- Prettier: 4-space indent, single quotes, 120 columns (2 spaces in json/yml/md). Kebab-case file names.
- `tsconfig` is strict, with `noUncheckedIndexedAccess`, `verbatimModuleSyntax` and `erasableSyntaxOnly`: no enums,
  no namespaces, no parameter properties. Imports use the `.ts` extension, and `import type` for types.
- Code that touches the browser or the worker takes its dependencies as parameters (`WorkerScope`, `Document`,
  `fetch`, `log`), so tests can pass fakes.
- Errors: a hook must never break Twitch. Catch, log through the `Logger`, and fall back to the original behavior.
- `Config` must stay JSON-serializable: it is embedded in the worker source.
- Build-time constants: `__WORKER_CODE__`, `__DEBUG__`, `__VERSION__` (defined in `scripts/build.ts`).

## Testing

- One `test/<area>.test.ts` per area, flat in `test/`.
- A fix comes with a test that fails without it.
- To debug in the browser, set `localStorage.adswapDebug = '1'` (log also kept in `globalThis.__adswapLog`) and
  `localStorage.adswapCapture = '1'` (playlists around ad breaks in `globalThis.__adswapCapture`, which holds signed
  URLs: never paste it publicly), then reload.
  `localStorage.adswapPrerollSwap = '0'` turns off moving to a backup in the middle of a pre-roll.

## Conventions

- Conventional Commits for commits and PR titles (`fix:`, `feat:`, `docs:`, `test:`, `chore:`); branches `type/kebab-name`.
- PRs are squash-merged into `main`; the title becomes the CHANGELOG entry. release-please opens the release PR
  (`fix` bumps the patch version, `feat` the minor one). Do not edit `CHANGELOG.md` or the version by hand.
- Every push to `main` moves the `beta` pre-release (version `<version>.<run number>`).
- User-facing text and docs are in plain English, short sentences.
