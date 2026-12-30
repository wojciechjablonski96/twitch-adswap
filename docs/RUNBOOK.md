# Runbook

What to do for a release, a rollback, or when Twitch changes something. How releases and the beta channel are built
is in the [Releasing section of the README](../README.md#releasing).

## Release

1. Try the beta first: every push to `main` puts a build in the
   [`beta` pre-release](https://github.com/wojciechjablonski96/twitch-adswap/releases/tag/beta).
2. Merge the release pull request that release-please keeps open. CI tags `v<version>`, creates the GitHub release as a
   draft, attaches four files and then publishes it. Until then the install links give the previous release.
3. Check that the release is published, is marked `Latest` and has all four: `twitch-adswap.user.js`, `twitch-adswap-ublock.js`,
   `twitch-adswap-chrome.zip` and `twitch-adswap-firefox.zip`.
4. Update each channel:

| Channel                                                                          | How it updates                                                                                     |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Userscript (GitHub)                                                              | By itself, from the latest release                                                                 |
| uBlock Origin                                                                    | By itself, when uBlock Origin fetches the resource again                                           |
| Userscript (Greasy Fork)                                                         | By itself. Check the version on [its page](https://greasyfork.org/en/scripts/610217-twitch-adswap) |
| Chrome Web Store                                                                 | By hand: upload `twitch-adswap-chrome.zip`                                                         |
| [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/twitch-adswap/) (AMO) | By hand: upload `twitch-adswap-firefox.zip`, and the source archive below                          |

AMO asks for the source, because the add-on is bundled. Make the archive from the tag:

```sh
git fetch origin tag v<version>
git archive --format=zip --prefix=twitch-adswap-<version>/ -o twitch-adswap-<version>-source.zip v<version>
```

Build instructions for the reviewer: Node 24, `npm ci`, `npm run build`; the add-on is in `dist/extension-firefox/`.

### A release left as a draft

When the build or the upload fails, the release stays a draft. Nothing is broken for users: the install links still
give the previous release. Only people with write access see the draft, on the
[releases page](https://github.com/wojciechjablonski96/twitch-adswap/releases).

First try **Re-run failed jobs** on the CI run. Do not re-run all jobs: release-please has already made the release, so
it would report none and the build would be skipped.

If that does not work, build the files from the tag, attach them, then publish the release:

```sh
git fetch origin tag v<version>
git switch --detach v<version>
npm ci && npm run build
gh release upload v<version> dist/twitch-adswap.user.js dist/twitch-adswap-ublock.js \
  dist/twitch-adswap-chrome.zip dist/twitch-adswap-firefox.zip --clobber
gh release edit v<version> --draft=false --latest
```

Do not delete the draft or its tag: release-please finds the previous release by them.

### When SonarQube is down

The `sonar` job of CI sends the analysis to the self-hosted SonarQube server. It fails when the server is down or the
`SONAR_TOKEN` secret has expired, and the CI run is red.

The release and the beta only need the `check` job (format, types, tests, build), so they are still made. Nothing has
to be done for them. Fix the server or the token, then run the failed job again to get the analysis.

Pull requests are not so lucky. The `Protect main` ruleset requires the `SonarQube Code Analysis` check, which the
server posts on the pull request. While the server is down, no pull request can be merged, unless that check is taken
off the ruleset for a moment. Put it back afterwards.

## Rollback

Installed userscripts and extensions only move to a higher version, so deleting a release does not bring users back to the old one. Roll
forward instead:

1. Revert the bad commit in a pull request titled `fix: ...`, so that release-please makes a patch release.
2. Merge it, check the beta, then release as above, stores included.

## Monitoring

AdSwap has no server and no telemetry. The signals are:

- the daily **Canary** workflow. GitHub emails a failed run, and the job summary lists the checks;
- [issues](https://github.com/wojciechjablonski96/twitch-adswap/issues) with debug logs.

The canary does not see the page: selectors, the player and the banner must be checked on Twitch.

## When the canary fails

Run it again with `npm run canary`, or on one live channel with `npm run canary <channel>`. Then:

| Check that failed                                                | Where to look                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `cannot list live channels` or `no site stream could be fetched` | Twitch's GQL or usher API, or the network of the run                                  |
| `new playback route: on for ...`                                 | `MASTER_PLAYLIST_RE` in `src/worker/hook.ts`: add the address of its master playlists |
| A player has no media playlist                                   | `src/worker/backup.ts` (token and usher requests), `backupPlayers`                    |
| A site variant has no height                                     | `parseMasterPlaylist` in `src/worker/playlist.ts`                                     |
| A `has no segment` line                                          | The playlist format: `src/worker/playlist.ts`                                         |
| Segments not titled `live` match no ad marker                    | `adMarkers` in `src/config.ts`                                                        |

A warning is not a failure. For example, one says that the site stream had no ad, so ad detection was not tested.

## When users see a problem

Ask for the debug log, as the bug report form describes. The two `Worker` messages show in the console even without
debug logs, and are not in the copied log. The first error of each kind that AdSwap did not expect shows there too, as a
warning that starts with `[AdSwap]`.

| Symptom                                                      | Look for                                                                         |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `could not replace Worker`                                   | Another script locked `Worker` first: only one Twitch ad blocker may be on       |
| `could not read the player worker`                           | Twitch changed how it starts its worker: `src/page/worker-hook.ts`               |
| Ads play, log says `ads left in`                             | Every backup had ads too: `backup <name> has ads`                                |
| Ads play, log says `backup access refused`                   | The reason ends the line (`status 429`: too many requests)                       |
| `master playlist: error` or `media playlist: error`          | A bug, or a new playlist format: `src/worker/hook.ts`                            |
| Ads play, log shows no ad break                              | A new kind of ad: `unknown DATERANGE class`. Ask for a capture (`adswapCapture`) |
| `reload: React root not found` or `reload: player not found` | Twitch changed its React player: `src/page/player.ts`                            |
| Twitch's ad notice stays on the player                       | Changed selectors: `src/page/banner.ts`                                          |

### Ask for a capture

Ask for a capture only when the debug log does not show the cause, such as `unknown DATERANGE class`. The user sets
`localStorage.adswapCapture = '1'`, reloads, and after an ad runs `copy(JSON.stringify(__adswapCapture))`.

**A capture holds signed playlist and segment URLs.** Anyone who has them can fetch the stream until the signature
expires. Never paste a capture in a public issue or pull request. Ask for it in private.
