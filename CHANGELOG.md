# Changelog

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
