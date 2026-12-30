# Privacy policy

AdSwap for Twitch (browser extension, userscript and uBlock Origin scriptlet) does not collect, store or share any personal data.

- No tracking, no analytics, no telemetry, no cookies of its own.
- It has no server of its own and sends nothing to the developer or to any third party.
- It runs only on twitch.tv pages. The only requests it makes go to Twitch's own servers (`gql.twitch.tv` and Twitch's video servers under `ttvnw.net`), to get an ad-free copy of the stream you are watching. They are first made as a signed-out viewer. Only if Twitch refuses that, the request for a stream token is sent to `gql.twitch.tv` again with the session identifiers Twitch's own page already sends there (`Client-Integrity`, `X-Device-Id`, `Client-Version` and `Client-Session-Id`). By default AdSwap does not read your login token from those requests, and never sends it with them.
- It saves nothing on your device. It only reads a few optional debug switches from the page's `localStorage` (such as `adswapDebug`), which exist only if you set them yourself.

The source code is public: https://github.com/wojciechjablonski96/twitch-adswap

Questions: https://github.com/wojciechjablonski96/twitch-adswap/issues
