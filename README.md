# Twitch AdSwap

Blocks Twitch's stitched video ads. It's available as a userscript and as a uBlock Origin
scriptlet, and works the same way as `pixeltris/TwitchAdSolutions` (vaft / video-swap).

## How it works

1. The Twitch player downloads its HLS playlists inside a Web Worker. AdSwap replaces
   `window.Worker`. When Twitch creates the player worker, AdSwap reads its source and puts a
   `fetch` hook in front of it.
2. The hook reads the master playlist (`usher.ttvnw.net/api/channel/hls/<channel>.m3u8`) and
   records the available qualities.
3. Every time the media playlist refreshes (about every 2 seconds), the hook looks for ad
   markers (`stitched`, `twitch-stitched-ad`, ...).
4. When it finds an ad, it asks GQL for a new `PlaybackAccessToken` with a different
   `playerType` (`embed`, `popout`, `autoplay`, ...). That stream is often ad-free, and the
   player gets its playlist instead of the original one.
5. If every backup stream has ads too, AdSwap strips the ad segments. The ad isn't shown, but
   the video may stall for as long as the ad lasts.

The main thread also captures the headers the site sends to GQL (`Client-Integrity`,
`X-Device-Id`, ...) and passes them to the worker, so Twitch accepts the backup requests.

## Installation

Pick one of the two options below, not both. Also turn off any other Twitch ad blocking script or
extension, because they replace `Worker` too.

### Option A: userscript

1. Install **Violentmonkey** or **Tampermonkey**.
2. Create a new script and paste the contents of `twitch-adswap.user.js`.
3. Reload Twitch.

### Option B: uBlock Origin

1. Open the uBlock Origin dashboard → **Settings** → check **I am an advanced user** → click the
   gear icon next to it.
2. Set `userResourcesLocation` to the raw URL of `dist/twitch-adswap-ublock.js`, for example:
   ```
   https://raw.githubusercontent.com/wojciechjablonski96/twitch-adswap/main/dist/twitch-adswap-ublock.js
   ```
   If the setting already has a value, add the URL after it, separated by a space.
3. In **My filters**, add:
   ```
   twitch.tv##+js(twitch-adswap.js)
   ```
4. Reload Twitch. If the scriptlet doesn't load, use **Purge all caches** and then **Update now**
   in the **Filter lists** tab.

The raw URL only works once the repository is public.

## Configuration

The options are in the `CONFIG` object at the top of the script:

| Option | Meaning |
|---|---|
| `backupPlayers` | Player types to try, in order |
| `adMarkers` | Strings that identify an ad in the playlist |
| `sendAuthorization` | Also use your login for the backup stream (default: off) |
| `showBanner` | Show a notice on the player during ad breaks |
| `debug` | Write detailed logs to the console |

To use a custom configuration with uBlock Origin, edit `twitch-adswap.user.js` and run
`npm run build`. Then point `userResourcesLocation` to your own copy of the generated file.

## Limitations

- Twitch changes these mechanisms often. If ads come back, first try reordering
  `backupPlayers` or adding new markers.
- The backup stream may have a lower quality, for example 720p instead of 1080p60.
- There may be a short stutter when switching between the original and the backup stream.
- VODs are not handled, but they usually don't have ads stitched into the stream.

## Development

You need Node 18 or later. There are no dependencies to install.

```sh
npm run build  # generate dist/twitch-adswap-ublock.js from the userscript
npm run lint   # syntax check
npm test       # worker tests with simulated playlists, and uBO build checks
```

`twitch-adswap.user.js` is the only source file. `dist/` is generated: after changing the
userscript, run `npm run build` and commit both files. The tests fail if `dist/` is out of date.

GitHub Actions CI runs the same commands on every push to `main` and on every pull request.

## License

[MIT](LICENSE)
