<div align="center">

<img src="assets/banner.svg" alt="AdSwap for Twitch: blocks Twitch's stitched video ads, as a browser extension, a userscript or a uBlock Origin scriptlet." width="100%">

[![CI](https://github.com/wojciechjablonski96/twitch-adswap/actions/workflows/ci.yml/badge.svg)](https://github.com/wojciechjablonski96/twitch-adswap/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/wojciechjablonski96/twitch-adswap)](https://github.com/wojciechjablonski96/twitch-adswap/releases/latest)
[![Quality gate](https://sonarqube.wojciechjablonski.com/api/project_badges/measure?project=wojciechjablonski96_twitch-adswap_40f40b5a-b56e-48f8-b1ae-75c6ba580975&metric=alert_status&token=sqb_61795a98129a6a61051ab21d2c823f6fc03d358e)](https://sonarqube.wojciechjablonski.com/summary/new_code?id=wojciechjablonski96_twitch-adswap_40f40b5a-b56e-48f8-b1ae-75c6ba580975)
[![Coverage](https://sonarqube.wojciechjablonski.com/api/project_badges/measure?project=wojciechjablonski96_twitch-adswap_40f40b5a-b56e-48f8-b1ae-75c6ba580975&metric=coverage&token=sqb_61795a98129a6a61051ab21d2c823f6fc03d358e)](https://sonarqube.wojciechjablonski.com/summary/new_code?id=wojciechjablonski96_twitch-adswap_40f40b5a-b56e-48f8-b1ae-75c6ba580975)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Node 24](https://img.shields.io/badge/Node-24-5FA04E?logo=nodedotjs&logoColor=white)
![esbuild](https://img.shields.io/badge/esbuild-FFCF00?logo=esbuild&logoColor=black)
![License: MIT](https://img.shields.io/badge/License-MIT-blue)

</div>

> **Unofficial project**, not affiliated with or endorsed by Twitch. Blocking ads may go against the Twitch Terms of
> Service. See the [disclaimer](#disclaimer).

When Twitch stitches an ad into a live stream, AdSwap gives the player the same stream without the ad, fetched as
another Twitch player, so the stream keeps playing instead of the ad.

## How it works

1. The Twitch player downloads its HLS playlists inside a Web Worker. AdSwap replaces
   `window.Worker`. When Twitch creates the player worker, AdSwap reads its source and puts a
   `fetch` hook in front of it.
2. The hook reads the master playlist (`usher.ttvnw.net/api/[v2/]channel/hls/<channel>.m3u8`) and
   records the available qualities.
3. Every time the media playlist refreshes (about every 2 seconds), the hook looks for ad
   markers (`stitched`, `twitch-stitched-ad`, ...). The break is over when they are gone, or as soon
   as Twitch marks the return to the live (a `twitch-stream-source` range set to `live`, after the
   last ad, followed by two live segments): Twitch keeps the ads in the playlist for about 30 s more.
4. When it finds an ad, it asks GQL for a new `PlaybackAccessToken` with a different
   `playerType` (`site`, `embed`, `popout`, `autoplay`, ...), as a signed-out viewer. That stream is often ad-free, and the
   player gets its playlist instead of the original one. A search waits 8 seconds at most: a backup
   stream that has not answered by then counts as failed.
5. If every backup stream has ads too, AdSwap strips the ad segments. The ad isn't shown, but
   the video may pause while it waits for a backup stream to become ad-free again. **If no stream
   without ads is found within 10 seconds, AdSwap lets the ad play**: an ad is better than a
   frozen video with a spinner for the whole break. It keeps checking the backup streams, and
   switches to one as soon as it is ad-free. If the stream has nothing but ads from the start (for
   example a pre-roll right after loading the page), the ad is left in at once: removing it would
   leave the player on "channel offline". The banner then says "No ad-free stream right now: the
   ad plays". Once a backup stream is used, AdSwap does not go back
   to the original stream until the ad break ends. If that backup gets ads too, AdSwap moves to another ad-free
   backup stream, and strips the ads only when none is left: going back to the original
   stream in the middle of a break leaves the player stuck on "channel offline".
6. Backup streams are H.264 only. On 1440p and higher streams, which Twitch sends as HEVC, AdSwap
   first reloads the player on the H.264 qualities, so it can play the backup stream. Until the
   reload is done, the ad segments are only stripped, so the screen does not go black. Two minutes
   after the break, if no ad came, the player is reloaded back on 1440p+. If Twitch answers that
   reload with a pre-roll, the player goes back to H.264 for it and the next try waits twice as long;
   after three such pre-rolls the channel stays on H.264.
7. When the ad break ends, a player on a backup stream stays on it: reloading it on the original
   stream would get a fresh pre-roll from Twitch. If that backup has a lower quality than the one
   picked (e.g. 360p instead of 1080p), the player is reloaded on the original stream two minutes
   after the break, with the same waits as the return to 1440p+ (step 6). During some ads Twitch also plays the channel in a
   small picture-by-picture player whose stream is ad-free: when every backup stream has ads (as on a
   pre-roll), the main player plays that stream instead, and goes back to its own once the break is
   over. The segment numbers are kept continuous across these streams, so the player never stalls on
   a switch. An ad left in from its start (see step 5, e.g. a pre-roll) plays to its end, so
   Twitch's ad overlay closes by itself and no reload brings a new pre-roll. An ad left in after
   10 seconds is cut as soon as a stream is ad-free: Twitch's ad overlay then stays on screen after
   the break, so AdSwap reloads the player once to clear it.
8. If the player stops fetching the stream during an ad break (for example, stuck on "channel
   offline"), AdSwap reloads it after about 8 seconds, at most 3 times, unless you paused it.
9. Twitch can also play an ad in a separate `<video>`, outside the player's stream, for example
   in a small box above the chat while the live goes on. The worker never sees these, so the page
   looks for them every half second (a source on `media-amazon.com`, or an ad label on a video
   that is not the player and does not play from Twitch) and hides, mutes and pauses them.

Backup streams are requested without your session headers, so Twitch does not count them as
extra views of your session and give them a pre-roll of their own. The main thread still
captures the headers the site sends to GQL (`Client-Integrity`, `X-Device-Id`, ...) and passes
them to the worker. If Twitch refuses a backup request, the worker first asks again as a
signed-out viewer on a made-up device (a random `X-Device-Id`), and sends your headers only if
Twitch refuses that too. Each backup also gets its own playback session (a random
`play_session_id`), so it is not a second playback of the one you are watching.

## Installation

Pick one of the options below, not more. Also turn off any other Twitch ad blocking script or
extension, because they replace `Worker` too.

### Option A: userscript

1. Install **Violentmonkey** or **Tampermonkey**.
2. Open
   [`twitch-adswap.user.js` from the latest release](https://github.com/wojciechjablonski96/twitch-adswap/releases/latest/download/twitch-adswap.user.js).
   The extension offers to install it, and it updates itself from new releases. The script is still called
   **Twitch AdSwap** there: a new name could break its updates.
3. Reload Twitch.

### Option B: uBlock Origin

1. Open the uBlock Origin dashboard → **Settings** → check **I am an advanced user** → click the
   gear icon next to it.
2. Set `userResourcesLocation` to:
   ```
   https://github.com/wojciechjablonski96/twitch-adswap/releases/latest/download/twitch-adswap-ublock.js
   ```
   If the setting already has a value, add the URL after it, separated by a space.
3. In **My filters**, add:
   ```
   twitch.tv##+js(twitch-adswap.js)
   ```
4. Reload Twitch. If the scriptlet doesn't load, use **Purge all caches** and then **Update now**
   in the **Filter lists** tab.

### Option C: browser extension

- **Chrome, Edge and other Chromium browsers:** install
  [AdSwap for Twitch from the Chrome Web Store](https://chromewebstore.google.com/detail/twitch-adswap/icbagkingookejhmheobgafcnoocpion).
  It updates itself. Edge can install it from there too, after you allow extensions from other
  stores.

  To load it by hand instead, download
  [`twitch-adswap-chrome.zip` from the latest release](https://github.com/wojciechjablonski96/twitch-adswap/releases/latest/download/twitch-adswap-chrome.zip)
  and unzip it. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and
  pick the unzipped folder. It does not update itself: repeat with each release.

- **Firefox** (140 or later): install
  [AdSwap for Twitch from Firefox Add-ons](https://addons.mozilla.org/firefox/addon/twitch-adswap/).
  It updates itself. A new version can get there later than the GitHub release.

### Beta channel

The [`beta` pre-release](https://github.com/wojciechjablonski96/twitch-adswap/releases/tag/beta)
holds a build of every change merged into `main`, before it is in an official release. Use it to
try new fixes early; it may have bugs. Install the beta or the official version, never both: turn
the official one off first.

- **Userscript:** open
  [`twitch-adswap.user.js` from the beta pre-release](https://github.com/wojciechjablonski96/twitch-adswap/releases/download/beta/twitch-adswap.user.js).
  It installs as **Twitch AdSwap (beta)**, with a version like `1.4.1.57` (the last release plus a
  build number), and updates itself from the beta pre-release.
- **uBlock Origin:** in option B, use this URL instead:
  ```
  https://github.com/wojciechjablonski96/twitch-adswap/releases/download/beta/twitch-adswap-ublock.js
  ```
- **Extension:** the beta pre-release also has `twitch-adswap-chrome.zip`, to load unpacked as in
  option C. It does not update itself.

To go back to the official version, remove the beta and install the official one as above.

## Configuration

The defaults are in [`src/config.ts`](src/config.ts):

| Option              | Meaning                                                  |
| ------------------- | -------------------------------------------------------- |
| `clientId`          | Public Client-ID of the Twitch website, used for GQL     |
| `backupPlayers`     | Player types to try, in order (each name only once)      |
| `adMarkers`         | Strings that identify an ad in the playlist              |
| `sendAuthorization` | Also use your login for the backup stream (default: off) |
| `showBanner`        | Show a notice on the player during ad breaks             |
| `debug`             | Write detailed logs to the console (see below)           |
| `prerollSwap`       | Move a pre-roll to an ad-free backup (default: on)       |
| `capture`           | Keep the playlists around each ad break (default: off)   |

To change them, edit the file and run `npm run build`; the scripts are written to `dist/`.

To turn on the detailed logs without rebuilding, run this in the console of a Twitch tab and reload
the page:

```js
localStorage.adswapDebug = '1';
```

`localStorage.removeItem('adswapDebug')` turns them off again.

When a pre-roll starts with no ad-free backup, it plays until a backup stream turns ad-free; the player
then moves to it, and Twitch's ad notice is hidden until the next break. To let such a pre-roll play
whole instead, run this in the console and reload:

```js
localStorage.adswapPrerollSwap = '0';
```

With the debug logs on, a playlist tag (`EXT-X-DATERANGE`) of a class AdSwap does not know is
logged once: a sign that Twitch may mark ads in a new way.

To help with an ad that gets through, AdSwap can keep the player's playlists around each ad
break: a few before it, all of it, and a few after. Run this in the console and reload:

```js
localStorage.adswapCapture = '1';
```

After an ad, `copy(JSON.stringify(__adswapCapture))` in the console copies them (in Chrome and
Firefox). They hold signed playlist and segment URLs, with no login data: do not paste them in a public issue.
`localStorage.removeItem('adswapCapture')` turns it off.

## Limitations

- Twitch changes these mechanisms often. If ads come back, first try reordering
  `backupPlayers` or adding new markers.
- The backup stream may have a lower quality, for example 720p instead of 1080p60.
- There may be a short stutter when switching between the original and the backup stream. On a
  1440p+ stream the player is reloaded on the H.264 qualities when an ad break starts, and plays at
  most 1080p until it is reloaded back on 1440p+ a while after the break. If that reload gets a
  pre-roll, the ad can show for a moment, until the player is back on H.264. While the main player plays the picture-by-picture stream, the
  quality is 360p at most.
- The player reload uses Twitch's internal React components; if Twitch renames them, the reload is
  skipped (logged with `debug` on). It is also skipped while the player is paused, and when the request
  comes from another channel than the one the page address names. A skipped reload is asked again
  every 10 seconds, 3 times at most, while it is still needed. On a 1440p+ stream the ad segments
  are only stripped until the reload is done.
- VODs are not handled, but they usually don't have ads stitched into the stream.

## Development

To report a bug or send a change, see [CONTRIBUTING.md](CONTRIBUTING.md).

You need Node 24 or later (see `.nvmrc`): it runs the TypeScript sources directly, without a compile step.

```sh
npm install
npm run dev           # rebuild on every change and serve dist/ on http://127.0.0.1:8787
npm run build         # write the userscript, the uBO resource and the extension packages to dist/
npm test              # unit tests, simulated playlists and checks on the built files
npm run test:coverage # the same tests with coverage, written to coverage/lcov.info
npm run typecheck     # tsc
npm run format        # prettier
npm run format:check  # prettier, without writing
npm run check         # format check + typecheck + tests
npm run canary        # live check of Twitch's APIs and playlists (needs network)
```

`npm run dev` uses the port in the `PORT` environment variable, if it is set.

CI runs `format:check`, `typecheck`, `test:coverage` and `build`, then the SonarQube analysis. Releases and betas
only wait for the first four.

```sh
# before pushing, the closest local equivalent of CI:
npm run check && npm run build
```

The **Canary** workflow (`.github/workflows/canary.yml`) runs `scripts/canary.ts` every day, and on demand from
the Actions tab. With no browser, it asks Twitch for the site's stream and for each backup player type of a top live
channel, the same way the worker does, and checks the access tokens, the playlists, the `live` segment titles and the
ad markers. It also fails when Twitch turns on a new playback route that AdSwap does not filter yet. A failed run means Twitch changed something the worker relies on; the job summary lists the checks. It
cannot see the page (selectors, the player, the banner): check those on Twitch with `localStorage.adswapDebug = '1'`.

### Layout

- `src/worker/` runs inside Twitch's player worker: playlist parsing, backup streams, the
  `fetch` hook.
- `src/page/` runs on the page: it replaces `Worker`, captures the GQL headers, shows the banner
  and reloads Twitch's player when the worker asks for it. It also hides separate video ads,
  mirrors the picture-by-picture player during a pre-roll and keeps captured playlists.
- `scripts/build.ts` bundles both with esbuild. The worker bundle is inlined into the page
  bundle, which becomes the userscript (readable), the uBlock Origin resource (minified) and the
  browser extensions for Chrome and Firefox (readable, the same code as the userscript).

### Trying changes in the browser

1. Run `npm run dev`.
2. In Violentmonkey, open `http://127.0.0.1:8787/twitch-adswap.user.js` and install it. On the
   install page, check **Track local file** so Violentmonkey picks up each rebuild.
3. Disable the release version of the script while you test. The dev build is called
   "Twitch AdSwap (dev)", has `debug` on and never updates itself.

To test the uBlock Origin build instead:

1. Run `npm run dev`.
2. In uBlock Origin's advanced settings, set `userResourcesLocation` to the dev server,
   replacing the release URL while you test:
   ```
   http://127.0.0.1:8787/twitch-adswap-ublock.js
   ```
3. In **My filters**, add `twitch.tv##+js(twitch-adswap.js)`, the same filter as the release.
4. uBlock Origin caches the resource, so after each rebuild go to **Filter lists**, click
   **Purge all caches** and then **Update now**, and reload Twitch.

Violentmonkey picks up changes without that step, so it's quicker for day-to-day work. Use
uBlock Origin to check the minified build before a release.

To test the browser extension instead (disable the userscript and the uBlock Origin scriptlet first):

1. Run `npm run dev`. Each rebuild also writes the unpacked extensions to `dist/extension-chrome/`
   and `dist/extension-firefox/`.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and
   pick `dist/extension-chrome/`. In Firefox, open `about:debugging#/runtime/this-firefox`, click
   **Load Temporary Add-on** and pick `dist/extension-firefox/manifest.json`.
3. After each rebuild, click the extension's reload button on that page, then reload Twitch.

### Releasing

Every push to `main` and every pull request runs CI (format, typecheck, tests, build, SonarQube).
Releases are made with [release-please](https://github.com/googleapis/release-please-action),
from [Conventional Commits](https://www.conventionalcommits.org/):

- Give each pull request a conventional title and squash-merge it; the title becomes the commit
  on `main`. `fix:` releases a patch, `feat:` a minor version, and `feat!:` or a
  `BREAKING CHANGE:` footer a major one. `docs:`, `test:`, `ci:`, `chore:` and `refactor:`
  don't release anything.
- After each push to `main`, release-please opens or updates a "release" pull request that bumps
  the version in `package.json` and adds the changes to [`CHANGELOG.md`](CHANGELOG.md).
- Merging that pull request tags `v<version>` and creates the GitHub release as a draft. CI attaches both
  scripts to it, then publishes it. Installed userscripts update from there.
- After each push to `main`, CI also builds the beta channel
  (`node scripts/build.ts --beta <run number>`, version `<package version>.<run number>`) and
  puts it in the `beta` pre-release, whose tag it moves to that commit. GitHub never treats a pre-release as the
  latest release, so official installs never get it.
- CI also attaches the extension packages, `twitch-adswap-chrome.zip` (Chrome Web Store, Edge
  Add-ons) and `twitch-adswap-firefox.zip` (Firefox Add-ons). They are not published to the stores
  automatically: upload them from the release by hand. The Firefox add-on id
  (`twitch-adswap@wojciechjablonski96`) must never change once the add-on is published.

What to do after a release, how to roll one back, and what to do when the canary fails is in the
[runbook](docs/RUNBOOK.md).

Don't change the version in `package.json` by hand: release-please tracks it in
[`.release-please-manifest.json`](.release-please-manifest.json).

### SonarQube

CI sends every push to `main` and every pull request to the self-hosted SonarQube server, with
test coverage. On a pull request the server posts its analysis and quality gate on the PR. The
analysis needs the `SONAR_TOKEN` and `SONAR_HOST_URL` secrets and is skipped without them; the
project settings are in [`sonar-project.properties`](sonar-project.properties).

The release and the beta do not wait for the analysis. When the server is down the CI run is red, but both are still
made.

## System Overview

AdSwap is two esbuild bundles built from `src/` by `scripts/build.ts`. The page bundle (`src/page/`) runs on
`twitch.tv` and replaces `window.Worker`; when Twitch starts its player worker from a `blob:` URL, the page prepends the
config global (`__ADSWAP_CONFIG__`) and the worker bundle (`src/worker/`) to the worker source. In the worker, a `fetch`
hook watches HLS playlists and, during ad breaks, swaps in an ad-free backup playlist (or another player's ad-free
playlist), else strips the ad segments, holds the player on its last live segment, or leaves the ad in. The two sides
talk only through `postMessage` messages tagged with `__adswap` (Twitch's hls.js player has no such worker: the same
hook then runs on the page): the page sends captured GQL headers, the worker sends
ad-break events, its debug log lines (`log`) and, with `capture` on, the playlists around each break (`capture`), and
asks the page to reload Twitch's player (`reload-player`) when the stream changes codec, to clear Twitch's ad UI after
an ad cut short, to recover a stalled player, or to leave a lower-quality backup after the break. The shared types and the protocol are in `src/config.ts`, `src/log.ts` and `src/messages.ts`.

## Subdirectories & System Boundaries

- `src`: [`./src/README.md`](./src/README.md) - shared `Config` / `DEFAULT_CONFIG` and the `localStorage` flag helpers
  (`debugFlagSet` / `DEBUG_STORAGE_KEY`, `prerollSwapOn`, `captureFlagSet`), `createLogger` / `recordLogLine`, and the
  page-worker message protocol (`CONFIG_GLOBAL`, `HeadersMessage`, `WorkerEvent`, `CaptureMessage`,
  `isAdSwapMessage`).
- `src/page`: [`./src/page/README.md`](./src/page/README.md) - page entry point, `hookWorkerConstructor`,
  `captureGqlHeaders`, `reloadPlayer`, the ad-break banner, separate video ads
  ([`./src/page/video-ads.ts`](./src/page/video-ads.ts)), the picture-by-picture mirror
  ([`./src/page/pbyp-mirror.ts`](./src/page/pbyp-mirror.ts)) playlist capture
  ([`./src/page/capture.ts`](./src/page/capture.ts)) and the playlists of the hls.js player
  ([`./src/page/page-playlists.ts`](./src/page/page-playlists.ts)).
- `src/worker`: [`./src/worker/README.md`](./src/worker/README.md) - worker entry point, `installWorkerHook`,
  `createBackupFinder`, and pure HLS playlist helpers.
- `scripts`: [`./scripts/README.md`](./scripts/README.md) - `build.ts` (bundling, userscript, uBO resource and
  browser extension output to `dist/`), `zip.ts` (extension packages), `icon.ts` (the logo),
  `dev.ts` (watch and local server) and [`canary.ts`](./scripts/canary.ts) (live check of Twitch's APIs).
- `test/` holds the `node --test` suites and fixtures; it is test-only and has no contract file.

## Global Invariants

- The page code installs once, only on `twitch.tv` hosts, and patches only workers created from a Twitch `blob:` URL.
  In the worker, or on the page for Twitch's hls.js player, only live-channel master playlists (`usher.ttvnw.net/api/[v2/]channel/hls/<channel>.m3u8`) and their media
  playlists are intercepted; every other request passes through unchanged.
- Every page-worker message carries a string `__adswap` field and is stopped with `stopImmediatePropagation()` before
  Twitch's listeners see it.
- `Config` is JSON-serialized into the worker source, so it must stay plain data.
- The user's `Authorization` header is never sent with backup requests unless `sendAuthorization` is `true`.
- Hook failures degrade instead of breaking the site: an unreadable player worker starts unpatched, non-`ok` playlist
  responses are returned unchanged, header-capture errors are swallowed, and a failing backup player is skipped (if no
  backup is clean, the player gets another player's ad-free playlist, else the ad segments are stripped and it is held
  on its last live segment for up to 10 s, after which, or at once for a pre-roll, the ad is left in).

## Global Side Effects

- Replaces `window.Worker` (non-configurable) and wraps `window.fetch` on the page, and replaces `fetch` inside the
  player worker.
- During ad breaks, network requests to `https://gql.twitch.tv/gql` (playback access tokens; a refused token is asked
  again with a made-up `X-Device-Id`, then with the session headers), `https://usher.ttvnw.net` (backup master
  playlists), the selected backup media playlist URL, and the media playlists of the channel's other players.
- DOM banner on the video player and console logging. While an ad-free stream plays in place of an ad, a `<style>`
  element hides Twitch's own ad notice, its countdown, the ad's "Learn more" button and the "Ad ⓘ" one. Another `<style>`, always on,
  hides Twitch's display ads on the player, such as the Turbo upsell band under the video. Separate ad `<video>` elements are hidden (inline
  `display: none`), muted and paused, and marked with `data-adswap-ad-video`. After a pre-roll cut short, a second
  `<style>` (`TWITCH_PREROLL_UI_CSS`) hides Twitch's pre-roll UI until the next break. During a pre-roll left in with a
  picture-by-picture player, an overlay `<video>` mirrors the small player, a `<style>` hides it, and the main video is
  routed through a Web Audio gain node.
- Capture-phase passive `pointerdown` / `keydown` listeners on `document` (to tell a pause by the user from a stalled
  player).
- Reads `localStorage.adswapDebug`, `adswapPrerollSwap` and `adswapCapture`; sets the `__twitchAdSwapInstalled`
  global, and with debug or capture on keeps `__adswapLog` / `__adswapCapture` in memory.
- Reloads Twitch's player (React `setSrc` with a fresh access token) when the worker sends `reload-player`.
- Build tooling writes `dist/`; `npm run dev` serves it on `http://127.0.0.1:8787` by default.

## System Verification

- Run: `npm test`
- Full check (format, typecheck, tests): `npm run check`

## Credits

AdSwap works the same way as the vaft / video-swap scripts of
[pixeltris/TwitchAdSolutions](https://github.com/pixeltris/TwitchAdSolutions), which found that
other Twitch player types often get the stream without ads.

Several later ideas come from the vaft script maintained in
[ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions): hiding ads that Twitch
plays in separate video elements, ending a break on Twitch's live marker, asking for backup
tokens as a signed-out viewer, the `site` backup player type, removing Twitch's `twitch-maf-ad`
side-by-side ad range, logging unknown `EXT-X-DATERANGE` classes and capturing playlists. AdSwap's code for them is its own.

## Disclaimer

AdSwap for Twitch is an independent project. It is not affiliated with, endorsed by or sponsored
by Twitch Interactive, Inc. "Twitch" is a trademark of its owner and is used here only to
say which website the script works with.

The script only changes what your own browser requests and plays. It does not include,
host or redistribute any Twitch content, and it does not bypass DRM or encryption.

Use it at your own risk. Blocking ads may go against the Twitch Terms of Service, and Twitch
may change its site at any time so that the script stops working. The software is provided
"as is", without warranty of any kind (see the [license](LICENSE)).

## License

[MIT](LICENSE)
