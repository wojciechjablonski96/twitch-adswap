import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, describe, test } from 'node:test';
import vm from 'node:vm';
import { build, ublockResource, UBLOCK_RESOURCE, type BuildResult } from '../scripts/build.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { CLEAN_PLAYLIST, fakeScope, MAIN_MEDIA_URL, text, USHER_URL } from './fixtures.ts';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

let release: BuildResult;
let dev: BuildResult;
before(async () => {
    [release, dev] = await Promise.all([build(), build({ dev: true })]);
});

describe('userscript', () => {
    test('has a header with the package version and auto-update URLs', () => {
        assert.ok(release.userscript.startsWith('// ==UserScript==\n'));
        assert.match(release.userscript, new RegExp(`// @version\\s+${pkg.version.replaceAll('.', '\\.')}\n`));
        assert.match(
            release.userscript,
            /\/\/ @updateURL\s+https:\/\/github\.com\/.+\/releases\/latest\/download\/twitch-adswap\.user\.js\n/,
        );
        assert.match(release.userscript, /\/\/ @run-at\s+document-start\n/);
    });

    test('inlines the package version for the ad-start log', () => {
        for (const code of [release.userscript, release.ublock]) {
            assert.ok(!code.includes('__VERSION__'));
            assert.ok(code.includes(JSON.stringify(pkg.version)) || code.includes(`v${pkg.version}]`));
        }
    });

    test('the dev build has its own name and no auto-update URLs', () => {
        assert.match(dev.userscript, /\/\/ @name\s+Twitch AdSwap \(dev\)\n/);
        assert.doesNotMatch(dev.userscript, /@updateURL|@downloadURL/);
    });

    test('is valid JavaScript', () => {
        assert.doesNotThrow(() => new vm.Script(release.userscript));
    });
});

describe('uBlock Origin resource', () => {
    test('starts with its name and alias', () => {
        assert.ok(release.ublock.startsWith(`/// ${UBLOCK_RESOURCE}\n/// alias `));
    });

    test('has no blank lines (they would end the resource early)', () => {
        assert.ok(
            release.ublock
                .trimEnd()
                .split('\n')
                .every((line) => line.trim() !== ''),
        );
    });

    test('is valid JavaScript', () => {
        const code = release.ublock
            .split('\n')
            .filter((line) => !line.startsWith('///'))
            .join('\n');
        assert.doesNotThrow(() => new vm.Script(code));
    });

    test('refuses code with scriptlet placeholders', () => {
        assert.throws(() => ublockResource('const x = "{{1}}";'));
    });
});

test('the bundled worker code hooks fetch and swaps ads', async () => {
    const scope = fakeScope();
    const context = vm.createContext({
        ...scope,
        __ADSWAP_CONFIG__: DEFAULT_CONFIG,
        URL,
        URLSearchParams,
        Headers,
        Response,
        Request,
        console,
    });
    vm.runInContext(release.workerCode, context);
    const hookedScope = context as typeof scope;
    assert.notEqual(hookedScope.fetch, scope.fetch);

    await text(hookedScope, USHER_URL);
    assert.equal(await text(hookedScope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
});
