# Contributing

Thanks for helping. Bugs and ideas go in [issues](https://github.com/wojciechjablonski96/twitch-adswap/issues/new/choose),
security issues in a [private report](SECURITY.md).

## Reporting a bug

Use the bug report form. The most useful part is the debug log of the moment the problem happens: the form says how
to get it without tokens or URLs. Say how you use AdSwap (userscript, uBlock Origin or browser extension)
and in which browser: Twitch does not behave the same everywhere.

Do not paste a capture (`__adswapCapture`) in a public issue. It holds signed playlist URLs, so anyone who has it can
fetch the stream until the signature expires.

## Changing the code

Set-up, commands, layout and how to try a build in the browser are in the
[Development section of the README](README.md#development). Each directory has a `README.md` with its rules and
invariants: read the one of the code you change.

1. Open an issue first for anything larger than a small fix, so we agree on the approach.
2. Branch from `main`. Keep a pull request to one change.
3. A fix comes with a test that fails without it. Twitch's playlists are simulated in `test/fixtures.ts`.
4. Update `README.md` and the `README.md` of the directories you touch when the behavior changes.
5. Before pushing, run:
   ```sh
   npm run check && npm run build
   ```
6. Try the change in the browser with `npm run dev`, as the README describes.

## Commits and releases

Commit messages and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/):
`fix: ...`, `feat: ...`, `docs: ...`, `test: ...`, `chore: ...`. Pull requests are squash-merged, so the title
becomes the changelog entry. [release-please](https://github.com/googleapis/release-please-action) opens the release
pull request from them: `fix` bumps the patch version, `feat` the minor one.
