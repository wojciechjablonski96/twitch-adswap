# Changelog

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
