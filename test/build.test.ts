import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, describe, test } from 'node:test';
import vm from 'node:vm';
import {
    BROWSERS,
    build,
    EXTENSION_DESCRIPTION,
    EXTENSION_SCRIPT,
    extensionIcon,
    GECKO_ID,
    ublockResource,
    UBLOCK_RESOURCE,
    USERSCRIPT_ICON_SIZE,
    type BuildResult,
} from '../scripts/build.ts';
import { ICON_SIZES, iconPng } from '../scripts/icon.ts';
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

    test('has the logo as its icon', () => {
        const icon = /\/\/ @icon\s+data:image\/png;base64,(\S+)\n/.exec(release.userscript);
        assert.ok(icon);
        assert.deepEqual(Buffer.from(icon[1]!, 'base64'), iconPng(USERSCRIPT_ICON_SIZE));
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

describe('browser extensions', () => {
    const manifest = (result: BuildResult, browser: (typeof BROWSERS)[number]) =>
        JSON.parse(result.extensions[browser]['manifest.json'] as string) as Record<string, any>;

    test('hold a manifest, the page script and the icons, nothing else', () => {
        const icons = ICON_SIZES.map(extensionIcon);
        for (const browser of BROWSERS) {
            assert.deepEqual(Object.keys(release.extensions[browser]), ['manifest.json', EXTENSION_SCRIPT, ...icons]);
            assert.deepEqual(Object.values(manifest(release, browser).icons), icons);
        }
    });

    test('run the page script like the userscript: in the page, at document start, in every Twitch frame', () => {
        for (const browser of BROWSERS) {
            const m = manifest(release, browser);
            assert.equal(m.manifest_version, 3);
            assert.equal(m.version, pkg.version);
            assert.equal(m.name, 'Twitch AdSwap');
            assert.deepEqual(m.content_scripts, [
                {
                    matches: ['*://*.twitch.tv/*'],
                    js: [EXTENSION_SCRIPT],
                    run_at: 'document_start',
                    world: 'MAIN',
                    all_frames: true,
                },
            ]);
            assert.equal(m.permissions, undefined);
            assert.equal(m.host_permissions, undefined);
        }
    });

    test('ship the same readable code as the userscript', () => {
        for (const browser of BROWSERS) {
            const code = release.extensions[browser][EXTENSION_SCRIPT] as string;
            assert.ok(release.userscript.endsWith(code));
            assert.doesNotThrow(() => new vm.Script(code));
        }
    });

    test('Firefox gets a fixed add-on id and declares that no data is collected', () => {
        assert.deepEqual(manifest(release, 'firefox').browser_specific_settings.gecko, {
            id: GECKO_ID,
            strict_min_version: '140.0',
            data_collection_permissions: { required: ['none'] },
        });
        assert.equal(manifest(release, 'chrome').browser_specific_settings, undefined);
    });

    test('the description fits the stores (132 characters at most)', () => {
        assert.ok(EXTENSION_DESCRIPTION.length <= 132);
    });

    test('the dev build has its own name', () => {
        for (const browser of BROWSERS) assert.equal(manifest(dev, browser).name, 'Twitch AdSwap (dev)');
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
