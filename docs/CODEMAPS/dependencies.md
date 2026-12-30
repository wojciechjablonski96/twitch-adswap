<!-- Generated: 2026-12-22 | Files scanned: 34 | Token estimate: ~480 -->

# Dependencies

No runtime packages. Dev only: `esbuild`, `typescript`, `prettier`, `@types/node`. Node 24 or later.

## Twitch (undocumented, can change at any time)

| What                                   | Used for                            | Where                                   |
| -------------------------------------- | ----------------------------------- | --------------------------------------- |
| `gql.twitch.tv/gql`                    | `PlaybackAccessToken_Template`      | `worker/backup.ts`                      |
| `usher.ttvnw.net/api/[v2/]channel/hls` | Master playlists                    | `worker/hook.ts`, `worker/backup.ts`    |
| Media playlist hosts                   | Backup and other players' playlists | `worker/hook.ts`, `worker/backup.ts`    |
| HLS tags, `live` titles, ad markers    | Finding and stripping ads           | `worker/playlist.ts`, `config.ts`       |
| Player worker from a `blob:` URL       | Where the worker bundle goes        | `page/worker-hook.ts`                   |
| React fiber, `setSrc`                  | Player reload                       | `page/player.ts`                        |
| DOM selectors                          | Banner, ad UI, small player         | `page/banner.ts`, `page/pbyp-mirror.ts` |

`scripts/canary.ts` checks the network and playlist rows every day. The last three need a check in the browser.

## Browser APIs

`Worker`, `fetch`, synchronous `XMLHttpRequest`, `captureStream` / `mozCaptureStream`, Web Audio, CSS `:has()`

## CI and Delivery

- GitHub Actions: `ci.yml` (check, then sonar, release and beta side by side: npm code only runs in jobs with no write access and no secret), `canary.yml` (daily)
- release-please: version, changelog, release pull request
- SonarQube, self-hosted: skipped without `SONAR_TOKEN`. Releases and betas do not wait for it
- Channels: GitHub Releases, Greasy Fork, Chrome Web Store, Firefox Add-ons. See [the runbook](../RUNBOOK.md)
