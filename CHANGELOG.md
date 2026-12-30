# Changelog

## [1.10.2](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.10.1...v1.10.2) (2026-12-30)


### Bug Fixes

* capture GQL headers only from gql.twitch.tv and forget old media playlists ([#225](https://github.com/wojciechjablonski96/twitch-adswap/issues/225)) ([e1535e5](https://github.com/wojciechjablonski96/twitch-adswap/commit/e1535e5306334e76a258d2fe6d522ab2ebfdecca)), refs [#212](https://github.com/wojciechjablonski96/twitch-adswap/issues/212) [#215](https://github.com/wojciechjablonski96/twitch-adswap/issues/215)
* keep a borrowed playlist when the wait ends first ([#226](https://github.com/wojciechjablonski96/twitch-adswap/issues/226)) ([140090c](https://github.com/wojciechjablonski96/twitch-adswap/commit/140090cbe2eaeb86a0a4d09208876fc90ebae7bd)), refs [#214](https://github.com/wojciechjablonski96/twitch-adswap/issues/214)
* keep a media-key pause during a break, and read the channel of dashboard pages ([#227](https://github.com/wojciechjablonski96/twitch-adswap/issues/227)) ([459722b](https://github.com/wojciechjablonski96/twitch-adswap/commit/459722ba4d6f07eef6494c8299343c539f69069d)), refs [#209](https://github.com/wojciechjablonski96/twitch-adswap/issues/209) [#213](https://github.com/wojciechjablonski96/twitch-adswap/issues/213)
* keep the small player's ads from driving the main player's banner, ad UI and mirror ([#228](https://github.com/wojciechjablonski96/twitch-adswap/issues/228)) ([0c7f9f4](https://github.com/wojciechjablonski96/twitch-adswap/commit/0c7f9f438b14bc736b26a95bc232d37d8fc8081a)), refs [#207](https://github.com/wojciechjablonski96/twitch-adswap/issues/207) [#208](https://github.com/wojciechjablonski96/twitch-adswap/issues/208) [#210](https://github.com/wojciechjablonski96/twitch-adswap/issues/210) [#211](https://github.com/wojciechjablonski96/twitch-adswap/issues/211) [#222](https://github.com/wojciechjablonski96/twitch-adswap/issues/222)

## [1.10.1](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.10.0...v1.10.1) (2026-12-28)


### Bug Fixes

* handle empty backups, failed players and other channels' ads ([#203](https://github.com/wojciechjablonski96/twitch-adswap/issues/203)) ([053a6f5](https://github.com/wojciechjablonski96/twitch-adswap/commit/053a6f5aa8a026299b1628ffe3f8697e0d0b7b97))
* show unexpected errors in the console and why a backup is refused ([#206](https://github.com/wojciechjablonski96/twitch-adswap/issues/206)) ([9f58507](https://github.com/wojciechjablonski96/twitch-adswap/commit/9f5850795b395a1037a36324f96efbb3628b3a85))

## [1.10.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.9.7...v1.10.0) (2026-12-26)


### Features

* show the name AdSwap for Twitch on the extensions ([#195](https://github.com/wojciechjablonski96/twitch-adswap/issues/195)) ([56c97e8](https://github.com/wojciechjablonski96/twitch-adswap/commit/56c97e8b6e091694066f6c90cec56db368bb8d28))

## [1.9.7](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.9.6...v1.9.7) (2026-12-25)


### Bug Fixes

* ask an HEVC player to reload again in the next ad break ([#172](https://github.com/wojciechjablonski96/twitch-adswap/issues/172)) ([e5d60c9](https://github.com/wojciechjablonski96/twitch-adswap/commit/e5d60c9cc062afa9ce4b1147ef8602d5342c67d1)), refs [#168](https://github.com/wojciechjablonski96/twitch-adswap/issues/168)
* clear Twitch's ad UI when the small player's ads outlast the main player's ([#181](https://github.com/wojciechjablonski96/twitch-adswap/issues/181)) ([3360b51](https://github.com/wojciechjablonski96/twitch-adswap/commit/3360b51fc655156a3e2ea517a03d74394de5f6ee)), refs [#180](https://github.com/wojciechjablonski96/twitch-adswap/issues/180)
* do not ask again for an old reload as an ad break starts ([#185](https://github.com/wojciechjablonski96/twitch-adswap/issues/185)) ([cfda39c](https://github.com/wojciechjablonski96/twitch-adswap/commit/cfda39c40b1a0725e1882a7ec0c411d0c531e80e)), refs [#184](https://github.com/wojciechjablonski96/twitch-adswap/issues/184)
* do not bring the ad banner back after moving to another channel ([#165](https://github.com/wojciechjablonski96/twitch-adswap/issues/165)) ([d213697](https://github.com/wojciechjablonski96/twitch-adswap/commit/d2136971a280d6f1ad0aef1c7d0c486d9c965dbb))
* do not end an ad break while a player that was not reloaded still has ads ([#187](https://github.com/wojciechjablonski96/twitch-adswap/issues/187)) ([dbf60a5](https://github.com/wojciechjablonski96/twitch-adswap/commit/dbf60a543c047aa887cb37bc3319d271e8583f65)), refs [#186](https://github.com/wojciechjablonski96/twitch-adswap/issues/186)
* do not lose the live after an ad that was left in, then stripped ([#177](https://github.com/wojciechjablonski96/twitch-adswap/issues/177)) ([4a52e3f](https://github.com/wojciechjablonski96/twitch-adswap/commit/4a52e3f475172d247860fa2843c78088e451ef7d)), refs [#176](https://github.com/wojciechjablonski96/twitch-adswap/issues/176)
* do not play the end of an ad after the break, nor give an HEVC player an H.264 backup ([#167](https://github.com/wojciechjablonski96/twitch-adswap/issues/167)) ([9b888a5](https://github.com/wojciechjablonski96/twitch-adswap/commit/9b888a5cc42646a36352076015d63b95a428583a))
* do not reload a player that leaves its backup for an HEVC quality ([#175](https://github.com/wojciechjablonski96/twitch-adswap/issues/175)) ([acab4cd](https://github.com/wojciechjablonski96/twitch-adswap/commit/acab4cd2c2dbd8d61b83922cc82ee64bf9de8378)), refs [#171](https://github.com/wojciechjablonski96/twitch-adswap/issues/171)
* do not reload again a player that comes back from a reload with no ad ([#173](https://github.com/wojciechjablonski96/twitch-adswap/issues/173)) ([457e554](https://github.com/wojciechjablonski96/twitch-adswap/commit/457e5540df3718eaac7ea3bbaf9132eb70425740)), refs [#169](https://github.com/wojciechjablonski96/twitch-adswap/issues/169)
* do not start an ad break on a backup found after the last one was over ([#183](https://github.com/wojciechjablonski96/twitch-adswap/issues/183)) ([136f913](https://github.com/wojciechjablonski96/twitch-adswap/commit/136f913caf7912628ab8ea557ebddd63cf5bdce6)), refs [#182](https://github.com/wojciechjablonski96/twitch-adswap/issues/182)
* do not start an ad break on a channel the player has left ([#174](https://github.com/wojciechjablonski96/twitch-adswap/issues/174)) ([90c5dab](https://github.com/wojciechjablonski96/twitch-adswap/commit/90c5dabe06814d3206bf2e7ff72b4bd1db3bd09c)), refs [#170](https://github.com/wojciechjablonski96/twitch-adswap/issues/170)
* reject a playlist request the hls.js player gave up on ([#189](https://github.com/wojciechjablonski96/twitch-adswap/issues/189)) ([754b82a](https://github.com/wojciechjablonski96/twitch-adswap/commit/754b82a4646f88deda9794fdea7af3570f0ecbfa)), refs [#188](https://github.com/wojciechjablonski96/twitch-adswap/issues/188)
* remove the side-by-side ad from a playlist lent by another player ([#179](https://github.com/wojciechjablonski96/twitch-adswap/issues/179)) ([74543e9](https://github.com/wojciechjablonski96/twitch-adswap/commit/74543e963e4203fd58a49a702b882ff7c6aabe0b)), refs [#178](https://github.com/wojciechjablonski96/twitch-adswap/issues/178)

## [1.9.6](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.9.5...v1.9.6) (2026-12-24)


### Bug Fixes

* do not repeat or skip a moment when the player changes quality ([#163](https://github.com/wojciechjablonski96/twitch-adswap/issues/163)) ([f8c17d5](https://github.com/wojciechjablonski96/twitch-adswap/commit/f8c17d56d63978141b34cadac9a4235c90db2d31))
* keep an XML parsing error out of Firefox's console ([#159](https://github.com/wojciechjablonski96/twitch-adswap/issues/159)) ([964a870](https://github.com/wojciechjablonski96/twitch-adswap/commit/964a870484028153b329c90ed7243ecec6480b66))

## [1.9.5](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.9.4...v1.9.5) (2026-12-24)


### Bug Fixes

* block ads in Twitch's hls.js player ([#155](https://github.com/wojciechjablonski96/twitch-adswap/issues/155)) ([423ed5a](https://github.com/wojciechjablonski96/twitch-adswap/commit/423ed5a1e74ed0648ded88bafee8cef2badbdb48))
* do not reload the hls.js player when the small player stops ([#158](https://github.com/wojciechjablonski96/twitch-adswap/issues/158)) ([97ddc71](https://github.com/wojciechjablonski96/twitch-adswap/commit/97ddc71f068c4a9d62ddf89e419fe69e6e19d684))
* hide Twitch's new "Ad" button while the ad is blocked ([#154](https://github.com/wojciechjablonski96/twitch-adswap/issues/154)) ([a3595c6](https://github.com/wojciechjablonski96/twitch-adswap/commit/a3595c65e091f7a73c74608f6d8d820f9970673d))

## [1.9.4](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.9.3...v1.9.4) (2026-12-23)


### Bug Fixes

* ask for new backup sessions when every kept one has ads, and fix four playback bugs ([#148](https://github.com/wojciechjablonski96/twitch-adswap/issues/148)) ([0dc02f8](https://github.com/wojciechjablonski96/twitch-adswap/commit/0dc02f8de50032cc358e55309a04b3b77b1b3e1f))

## [1.9.3](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.9.2...v1.9.3) (2026-12-23)


### Bug Fixes

* give a player the live as soon as its own or another player's ads are over ([#146](https://github.com/wojciechjablonski96/twitch-adswap/issues/146)) ([eae9275](https://github.com/wojciechjablonski96/twitch-adswap/commit/eae9275de98a068100ce41cdc19a6f4fd2aee7ea))

## [1.9.2](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.9.1...v1.9.2) (2026-12-22)


### Bug Fixes

* keep page errors of the mirror and the Worker hook away from Twitch ([#134](https://github.com/wojciechjablonski96/twitch-adswap/issues/134)) ([2b53800](https://github.com/wojciechjablonski96/twitch-adswap/commit/2b538000595fac714c41d95bc8d858cdf7adf477))
* limit how long a player waits for a backup that does not answer ([#139](https://github.com/wojciechjablonski96/twitch-adswap/issues/139)) ([997cd8d](https://github.com/wojciechjablonski96/twitch-adswap/commit/997cd8d5ffc40dfdf8c9eff5a4ede88febb6ce84))
* reload the player of a team page when the worker asks ([#137](https://github.com/wojciechjablonski96/twitch-adswap/issues/137)) ([b2c54e6](https://github.com/wojciechjablonski96/twitch-adswap/commit/b2c54e66e6a094d1087f018f96e0f71b49b3bb84))
* share the backup requests in flight when the player loads its master again ([#136](https://github.com/wojciechjablonski96/twitch-adswap/issues/136)) ([94f790a](https://github.com/wojciechjablonski96/twitch-adswap/commit/94f790abb76fdecc8d015ee8530af662e8222d7b))
* shorten the freeze when no source is ad-free, and hide the ad's Learn more button ([#140](https://github.com/wojciechjablonski96/twitch-adswap/issues/140)) ([ef97314](https://github.com/wojciechjablonski96/twitch-adswap/commit/ef9731476f8703c2a605c457da129dbcaaccaaa1))

## [1.9.1](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.9.0...v1.9.1) (2026-12-20)


### Bug Fixes

* ask again for a player reload the page did not carry out ([#125](https://github.com/wojciechjablonski96/twitch-adswap/issues/125)) ([89e641b](https://github.com/wojciechjablonski96/twitch-adswap/commit/89e641b801bbb7d66ae890e8d95f14b414c54c87))
* do not end a break that a newer player worker still has ([#126](https://github.com/wojciechjablonski96/twitch-adswap/issues/126)) ([37f81fa](https://github.com/wojciechjablonski96/twitch-adswap/commit/37f81fa1d389b7960d63758fc7d0c30d8b91aebb))
* do not reload a player that waits on a slow backup search ([#124](https://github.com/wojciechjablonski96/twitch-adswap/issues/124)) ([05c32db](https://github.com/wojciechjablonski96/twitch-adswap/commit/05c32db62e21649442696877347923ce2a4856d8))
* find the segment URL when tags precede it in the held segment and renumbering ([#123](https://github.com/wojciechjablonski96/twitch-adswap/issues/123)) ([d6d4810](https://github.com/wojciechjablonski96/twitch-adswap/commit/d6d4810e8f0a8884c5082fc02a79abeede40fc88))
* forget the players gone for 30 minutes ([#112](https://github.com/wojciechjablonski96/twitch-adswap/issues/112)) ([dc94289](https://github.com/wojciechjablonski96/twitch-adswap/commit/dc942897ebde1457853f259c344e19ee21376c8c))
* free the blob URL of the patched player worker ([#133](https://github.com/wojciechjablonski96/twitch-adswap/issues/133)) ([8539b71](https://github.com/wojciechjablonski96/twitch-adswap/commit/8539b711597d5f37309a37cdc8ba3abd25822e8d))
* give the picture-by-picture player its own master during an H.264 switch ([#117](https://github.com/wojciechjablonski96/twitch-adswap/issues/117)) ([f8e181f](https://github.com/wojciechjablonski96/twitch-adswap/commit/f8e181ff26f98a1638e13e263a8545a1e00e1f11))
* give up a backup request that takes too long ([#119](https://github.com/wojciechjablonski96/twitch-adswap/issues/119)) ([f17d18d](https://github.com/wojciechjablonski96/twitch-adswap/commit/f17d18d494df9d5e5baf90c0e53dcc1ffdd91fe8))
* give up another player's playlist that takes too long ([#121](https://github.com/wojciechjablonski96/twitch-adswap/issues/121)) ([854e98c](https://github.com/wojciechjablonski96/twitch-adswap/commit/854e98ce19e582230d3c87e564886f4c9ba86256))
* install the Worker hook even when a page UI step fails ([#131](https://github.com/wojciechjablonski96/twitch-adswap/issues/131)) ([cb872b1](https://github.com/wojciechjablonski96/twitch-adswap/commit/cb872b13b3135007fcd7fa17f1b8fffe8d3af624))
* keep checking the other videos when one throws ([#120](https://github.com/wojciechjablonski96/twitch-adswap/issues/120)) ([76f72a2](https://github.com/wojciechjablonski96/twitch-adswap/commit/76f72a2f2ad175ef0005771206afad2494718db6))
* keep every player still playing in the channel's master list ([#130](https://github.com/wojciechjablonski96/twitch-adswap/issues/130)) ([7ba9979](https://github.com/wojciechjablonski96/twitch-adswap/commit/7ba9979ecb6149324dd0aea4a75bf0483eed8569))
* keep the backups when the player reloads the master playlist ([#109](https://github.com/wojciechjablonski96/twitch-adswap/issues/109)) ([0c8fa4e](https://github.com/wojciechjablonski96/twitch-adswap/commit/0c8fa4ea0842bca6b98df116be18b1fd003ee6ed))
* never break the player when the fetch hook fails ([#111](https://github.com/wojciechjablonski96/twitch-adswap/issues/111)) ([069a139](https://github.com/wojciechjablonski96/twitch-adswap/commit/069a13971cbae84b4021c3b62c23f0a43cd5dc49))
* never let a page error reach Twitch's worker calls ([#122](https://github.com/wojciechjablonski96/twitch-adswap/issues/122)) ([7c78079](https://github.com/wojciechjablonski96/twitch-adswap/commit/7c78079d6c9df9e4795c4065730879af0e2ac81f))
* reload the page's player only for the channel it shows ([#127](https://github.com/wojciechjablonski96/twitch-adswap/issues/127)) ([e408dcc](https://github.com/wojciechjablonski96/twitch-adswap/commit/e408dcc12272a95d8a2b53d0b03332df2ea64d64))
* share the token request of a backup between playlists asked for at once ([#114](https://github.com/wojciechjablonski96/twitch-adswap/issues/114)) ([0470cc4](https://github.com/wojciechjablonski96/twitch-adswap/commit/0470cc4cfaea29a84169d5b39992413a6a7dcb5f))
* start the wait for a better quality at the end of every ad break ([#129](https://github.com/wojciechjablonski96/twitch-adswap/issues/129)) ([7701d9d](https://github.com/wojciechjablonski96/twitch-adswap/commit/7701d9d8dfeb19eebda150179c573263025aae69))
* start Web Audio again when the browser suspends it ([#116](https://github.com/wojciechjablonski96/twitch-adswap/issues/116)) ([9ba5e1e](https://github.com/wojciechjablonski96/twitch-adswap/commit/9ba5e1e924ab0bccd65496e663919526b5160cf4))
* strip the URL of an ad segment when tags precede it ([#113](https://github.com/wojciechjablonski96/twitch-adswap/issues/113)) ([36e4c47](https://github.com/wojciechjablonski96/twitch-adswap/commit/36e4c478d3c1c8ad8b69c3e1cdd41dccc6c53a18))
* try the next token identity when a backup token request throws ([#118](https://github.com/wojciechjablonski96/twitch-adswap/issues/118)) ([075a322](https://github.com/wojciechjablonski96/twitch-adswap/commit/075a3226b7f6397f202dbe65040197dd93087e72))
* try the player's backup twice before reloading it during an ad break ([#132](https://github.com/wojciechjablonski96/twitch-adswap/issues/132)) ([c2ccb7f](https://github.com/wojciechjablonski96/twitch-adswap/commit/c2ccb7f37454420f9cdc797d900a081dc56d82a5))
* use again another player whose playlist did not answer in time ([#128](https://github.com/wojciechjablonski96/twitch-adswap/issues/128)) ([72f13fb](https://github.com/wojciechjablonski96/twitch-adswap/commit/72f13fb819caa9ad02f2237228b9d6f8091d1017))

## [1.9.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.8.0...v1.9.0) (2026-12-20)


### Features

* give every backup its own playback session ([#106](https://github.com/wojciechjablonski96/twitch-adswap/issues/106)) ([396db4a](https://github.com/wojciechjablonski96/twitch-adswap/commit/396db4aeafde3c46a12f78854abe3be3f13a98a2))
* pass over a backup that is too far behind the stream ([#107](https://github.com/wojciechjablonski96/twitch-adswap/issues/107)) ([3283dad](https://github.com/wojciechjablonski96/twitch-adswap/commit/3283dad6ca8e04c9036325a1dcc95bab9214092d))


### Bug Fixes

* end the ad break when the player stays silent after every stall reload ([#103](https://github.com/wojciechjablonski96/twitch-adswap/issues/103)) ([310a350](https://github.com/wojciechjablonski96/twitch-adswap/commit/310a3504a65177fa43b69d7fbda4f9e6ac0a7b81))
* search the backups again only every 3 s once none is ad-free ([#108](https://github.com/wojciechjablonski96/twitch-adswap/issues/108)) ([d4ae063](https://github.com/wojciechjablonski96/twitch-adswap/commit/d4ae06340afd53aff990ddfe38f3c2b5020558d2))

## [1.8.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.7.1...v1.8.0) (2026-12-17)


### Features

* try the site player as Twitch's iOS app asks for it as another backup ([#102](https://github.com/wojciechjablonski96/twitch-adswap/issues/102)) ([54a6b1d](https://github.com/wojciechjablonski96/twitch-adswap/commit/54a6b1d4b7dca80d01de8dacf3caabd9ab146079))


### Bug Fixes

* give the volume back to Twitch's controls once the user clicks during a mirror ([#101](https://github.com/wojciechjablonski96/twitch-adswap/issues/101)) ([2b8399c](https://github.com/wojciechjablonski96/twitch-adswap/commit/2b8399c46ce6f982d28a381a5405b0afd3905ae0))
* reload the player after an ad cut short only if Twitch's ad UI stays up ([#99](https://github.com/wojciechjablonski96/twitch-adswap/issues/99)) ([2e0c383](https://github.com/wojciechjablonski96/twitch-adswap/commit/2e0c3833250a41c5d8320cff55d6faaf896a0783))

## [1.7.1](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.7.0...v1.7.1) (2026-12-16)


### Bug Fixes

* decide whether to leave a backup on the height it serves now ([#93](https://github.com/wojciechjablonski96/twitch-adswap/issues/93)) ([0dcd61f](https://github.com/wojciechjablonski96/twitch-adswap/commit/0dcd61fa7fa9d38429ade99a5f434ce636c69d78))
* leave a stalled player alone while the page is hidden ([#97](https://github.com/wojciechjablonski96/twitch-adswap/issues/97)) ([1c2a2ee](https://github.com/wojciechjablonski96/twitch-adswap/commit/1c2a2ee6740086fddf58edd77e2d392025213ffa))

## [1.7.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.6.0...v1.7.0) (2026-12-15)


### Features

* ask a refused backup token as a signed-out viewer on a made-up device ([#86](https://github.com/wojciechjablonski96/twitch-adswap/issues/86)) ([1ef736b](https://github.com/wojciechjablonski96/twitch-adswap/commit/1ef736b9e87f2539a59234227c6e588f49b97644))
* end the ad break on Twitch's live marker ([#84](https://github.com/wojciechjablonski96/twitch-adswap/issues/84)) ([952c4dd](https://github.com/wojciechjablonski96/twitch-adswap/commit/952c4dde5e753b5c1862726643611ca573df7634))
* hide ads played in separate video elements ([#83](https://github.com/wojciechjablonski96/twitch-adswap/issues/83)) ([dcd74dd](https://github.com/wojciechjablonski96/twitch-adswap/commit/dcd74dde18996a9bc57e0582dbf646dfebec9c43))
* log unknown DATERANGE classes and capture playlists around ad breaks ([#88](https://github.com/wojciechjablonski96/twitch-adswap/issues/88)) ([e594486](https://github.com/wojciechjablonski96/twitch-adswap/commit/e5944868eb56e711093833b36caf44c88109e2d4))
* try the site backup player type ([#87](https://github.com/wojciechjablonski96/twitch-adswap/issues/87)) ([aadf068](https://github.com/wojciechjablonski96/twitch-adswap/commit/aadf0685a7c898c05f1564900695a223c43e7eaa))


### Bug Fixes

* drop unproven backups and remove Twitch's side-by-side ad range ([#90](https://github.com/wojciechjablonski96/twitch-adswap/issues/90)) ([07440d2](https://github.com/wojciechjablonski96/twitch-adswap/commit/07440d2f4d3ef626e0308b73c8eaefb647ba5d4a))
* keep the H.264 master when a picture-by-picture player opens, and timestamp every console message ([#89](https://github.com/wojciechjablonski96/twitch-adswap/issues/89)) ([933b0d2](https://github.com/wojciechjablonski96/twitch-adswap/commit/933b0d27ef6bf341960b3e112a7a4308ff942ae1))

## [1.6.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.5.0...v1.6.0) (2026-12-13)


### Features

* move a pre-roll to an ad-free backup by default ([#80](https://github.com/wojciechjablonski96/twitch-adswap/issues/80)) ([a2bfea3](https://github.com/wojciechjablonski96/twitch-adswap/commit/a2bfea35f649d18df61dbcfd74a7d593c2e60492))

## [1.5.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.4.2...v1.5.0) (2026-12-13)


### Features

* move a pre-roll to an ad-free backup, behind an experimental flag ([#79](https://github.com/wojciechjablonski96/twitch-adswap/issues/79)) ([927bd93](https://github.com/wojciechjablonski96/twitch-adswap/commit/927bd9319af93d4717c75ec8e757cc0d0dd06afc))


### Bug Fixes

* request backup tokens without the session headers ([#77](https://github.com/wojciechjablonski96/twitch-adswap/issues/77)) ([d98ad65](https://github.com/wojciechjablonski96/twitch-adswap/commit/d98ad65b255adc15c30d8018221f0ec4e6f191f2))
* show the picture-by-picture player only while it has no ad ([#75](https://github.com/wojciechjablonski96/twitch-adswap/issues/75)) ([8b6d10a](https://github.com/wojciechjablonski96/twitch-adswap/commit/8b6d10af59ae61d398b86f734a18d16042f5ec32))

## [1.4.2](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.4.1...v1.4.2) (2026-12-12)


### Bug Fixes

* show the live of Twitch's small player over a pre-roll with no ad-free source ([#72](https://github.com/wojciechjablonski96/twitch-adswap/issues/72)) ([6dbaab8](https://github.com/wojciechjablonski96/twitch-adswap/commit/6dbaab81b48fc0612dde732ae6053e2fe6f53ee0))

## [1.4.1](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.4.0...v1.4.1) (2026-12-12)


### Bug Fixes

* leave a lower-quality backup a while after an ad break ([#69](https://github.com/wojciechjablonski96/twitch-adswap/issues/69)) ([3fd766d](https://github.com/wojciechjablonski96/twitch-adswap/commit/3fd766d012a1702e96635111517197f457927fa0))
* play a pre-roll with no ad-free source once, whole, with no reload after it ([#66](https://github.com/wojciechjablonski96/twitch-adswap/issues/66)) ([cc05ced](https://github.com/wojciechjablonski96/twitch-adswap/commit/cc05ced584b2b155942051a6e2b66c854ef6e332))

## [1.4.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.3.1...v1.4.0) (2026-12-12)


### Features

* go back to 1440p+ (HEVC) a while after an ad break ([#60](https://github.com/wojciechjablonski96/twitch-adswap/issues/60)) ([f1c774a](https://github.com/wojciechjablonski96/twitch-adswap/commit/f1c774a30666d44f67fe17680b16208691e736a3))


### Bug Fixes

* hide Twitch's ad countdown while an ad-free stream plays ([#52](https://github.com/wojciechjablonski96/twitch-adswap/issues/52)) ([a9e03b4](https://github.com/wojciechjablonski96/twitch-adswap/commit/a9e03b46a5a7bfa4c677cc08e552fedede8bca93))
* hide Twitch's display ads (Turbo band under the video) ([#64](https://github.com/wojciechjablonski96/twitch-adswap/issues/64)) ([a26f56a](https://github.com/wojciechjablonski96/twitch-adswap/commit/a26f56a8879a2c2e28ed3daa667408ce242f1393))
* let the ad play when no ad-free source is found within 10 s ([#62](https://github.com/wojciechjablonski96/twitch-adswap/issues/62)) ([afba0e2](https://github.com/wojciechjablonski96/twitch-adswap/commit/afba0e2bfe47d5503dfa7dea6896eebdf17d01b8))
* move to another ad-free backup when the one in use gets ads, instead of a spinner ([#58](https://github.com/wojciechjablonski96/twitch-adswap/issues/58)) ([5ad7fe0](https://github.com/wojciechjablonski96/twitch-adswap/commit/5ad7fe092973a0d38c87d985935661c2bff132a3))
* never give a player another player's last live segment ([#56](https://github.com/wojciechjablonski96/twitch-adswap/issues/56)) ([9afc542](https://github.com/wojciechjablonski96/twitch-adswap/commit/9afc542536f26e9e091aaea4c335a7cc66d6a32a))

## [1.3.1](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.3.0...v1.3.1) (2026-12-11)


### Bug Fixes

* request the backup streams all at once, so the player waits less during an ad break ([#49](https://github.com/wojciechjablonski96/twitch-adswap/issues/49)) ([1b033c6](https://github.com/wojciechjablonski96/twitch-adswap/commit/1b033c614aa45d5188d1484b1ea7ef9336abac89))

## [1.3.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.2.3...v1.3.0) (2026-12-11)


### Features

* build Chrome and Firefox extension packages and attach them to releases ([#46](https://github.com/wojciechjablonski96/twitch-adswap/issues/46)) ([a64119d](https://github.com/wojciechjablonski96/twitch-adswap/commit/a64119d96603c1d5cec7f1a9d700d693e6f1c06c))

## [1.2.3](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.2.2...v1.2.3) (2026-12-11)


### Bug Fixes

* do not leave the "Ad removed" notice on screen after an ad break ([#43](https://github.com/wojciechjablonski96/twitch-adswap/issues/43)) ([60eda0b](https://github.com/wojciechjablonski96/twitch-adswap/commit/60eda0bca934d6d2e68e508b9b2cfcf0c13e69f2))

## [1.2.2](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.2.1...v1.2.2) (2026-12-11)


### Bug Fixes

* no ad loop or stall around ad breaks ([#35](https://github.com/wojciechjablonski96/twitch-adswap/issues/35)) ([1c9a759](https://github.com/wojciechjablonski96/twitch-adswap/commit/1c9a759498e3ad5b038a06b2c92ef1ecdffd014f))

## [1.2.1](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.2.0...v1.2.1) (2026-12-11)


### Bug Fixes

* do not end the ad break on the picture-by-picture player's ad-free playlist ([#32](https://github.com/wojciechjablonski96/twitch-adswap/issues/32)) ([a4fb486](https://github.com/wojciechjablonski96/twitch-adswap/commit/a4fb486a8bff1d57223ed4cc4c55576c8c3c5d38))

## [1.2.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.1.0...v1.2.0) (2026-12-11)


### Features

* turn on debug logs from the console with localStorage.adswapDebug ([#29](https://github.com/wojciechjablonski96/twitch-adswap/issues/29)) ([1942d13](https://github.com/wojciechjablonski96/twitch-adswap/commit/1942d1350a0d12df0627f1060a3adf71aadd19aa))

## [1.1.0](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.0.5...v1.1.0) (2026-12-11)


### Features

* show the script version in the ad-start console log ([#24](https://github.com/wojciechjablonski96/twitch-adswap/issues/24)) ([cbdf98e](https://github.com/wojciechjablonski96/twitch-adswap/commit/cbdf98e8eee9deb805c40ec92404ed86fe047eaf))


### Bug Fixes

* do not leave the player on "channel offline" when joining during an ad break ([#27](https://github.com/wojciechjablonski96/twitch-adswap/issues/27)) ([1d0748d](https://github.com/wojciechjablonski96/twitch-adswap/commit/1d0748de425ce008e4ae43be7708b81b936db660))

## [1.0.5](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.0.4...v1.0.5) (2026-12-11)


### Bug Fixes

* clear the ad banner when switching channel during an ad break ([#21](https://github.com/wojciechjablonski96/twitch-adswap/issues/21)) ([9046aec](https://github.com/wojciechjablonski96/twitch-adswap/commit/9046aecb8de89f19e5d93ee226fd2a37086c29d7))
* do not leave the player stuck on "channel offline" after an ad break ([#19](https://github.com/wojciechjablonski96/twitch-adswap/issues/19)) ([40ed6be](https://github.com/wojciechjablonski96/twitch-adswap/commit/40ed6be26ccba34eeea7feab4edfd11a5fb500a0))

## [1.0.4](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.0.3...v1.0.4) (2026-12-10)


### Bug Fixes

* do not splice an H.264 backup into an HEVC player ([#14](https://github.com/wojciechjablonski96/twitch-adswap/issues/14)) ([8090d96](https://github.com/wojciechjablonski96/twitch-adswap/commit/8090d96fd0e946ade74ea81e6bce1328af165fbd))

## [1.0.3](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.0.2...v1.0.3) (2026-12-10)


### Bug Fixes

* reload the player after a backup stream and on HEVC streams ([#12](https://github.com/wojciechjablonski96/twitch-adswap/issues/12)) ([2adaaf9](https://github.com/wojciechjablonski96/twitch-adswap/commit/2adaaf988c14b5c012b4a6f0c4a16a64cc36f409))

## [1.0.2](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.0.1...v1.0.2) (2026-12-10)


### Bug Fixes

* handle Twitch's v2 usher playlist API ([#10](https://github.com/wojciechjablonski96/twitch-adswap/issues/10)) ([b1ecc1b](https://github.com/wojciechjablonski96/twitch-adswap/commit/b1ecc1b8f27c4038a0d90c08e7543525d8fec285))

## [1.0.1](https://github.com/wojciechjablonski96/twitch-adswap/compare/v1.0.0...v1.0.1) (2026-12-10)


### Bug Fixes

* document the codebase with EGM contracts and fix contract drift ([#4](https://github.com/wojciechjablonski96/twitch-adswap/issues/4)) ([396f771](https://github.com/wojciechjablonski96/twitch-adswap/commit/396f77195816bdf36f671dda6c84924791a4ad47))
