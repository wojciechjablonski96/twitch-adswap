import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, describe, test } from 'node:test';
import vm from 'node:vm';
import {
    BETA_TAG,
    BROWSERS,
    build,
    edition,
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
let beta: BuildResult;
before(async () => {
    [release, dev, beta] = await Promise.all([build(), build({ dev: true }), build({ beta: 12 })]);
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

    test('the userscript keeps the name and namespace that script managers identify it by', () => {
        assert.match(release.userscript, /\/\/ @name\s+Twitch AdSwap\n/);
        assert.match(
            release.userscript,
            /\/\/ @namespace\s+https:\/\/github\.com\/wojciechjablonski96\/twitch-adswap\n/,
        );
    });

    test('the dev build has its own name and no auto-update URLs', () => {
        assert.match(dev.userscript, /\/\/ @name\s+Twitch AdSwap \(dev\)\n/);
        assert.doesNotMatch(dev.userscript, /@updateURL|@downloadURL/);
    });

    test('the beta build has its own name, a fourth version number, and updates from the beta pre-release', () => {
        assert.match(beta.userscript, /\/\/ @name\s+Twitch AdSwap \(beta\)\n/);
        assert.match(beta.userscript, new RegExp(`// @version\\s+${pkg.version.replaceAll('.', '\\.')}\\.12\n`));
        for (const field of ['updateURL', 'downloadURL']) {
            assert.match(
                beta.userscript,
                new RegExp(
                    `// @${field}\\s+https://github\\.com/.+/releases/download/${BETA_TAG}/twitch-adswap\\.user\\.js\n`,
                ),
            );
        }
        // The page logs the beta version.
        assert.ok(beta.userscript.includes(JSON.stringify(`${pkg.version}.12`)));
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
            assert.equal(m.name, 'AdSwap for Twitch');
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
        for (const browser of BROWSERS) assert.equal(manifest(dev, browser).name, 'AdSwap for Twitch (dev)');
    });

    test('the beta build has its own name and version', () => {
        for (const browser of BROWSERS) {
            assert.equal(manifest(beta, browser).name, 'AdSwap for Twitch (beta)');
            assert.equal(manifest(beta, browser).version, `${pkg.version}.12`);
        }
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
        AbortController,
        console,
    });
    vm.runInContext(release.workerCode, context);
    const hookedScope = context as typeof scope;
    assert.notEqual(hookedScope.fetch, scope.fetch);

    await text(hookedScope, USHER_URL);
    assert.equal(await text(hookedScope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
});

describe('edition', () => {
    const pkg = { version: '1.4.1', description: '', license: '', homepage: 'https://h', bugs: { url: '' } };

    test('a beta version sorts above its release and below the next one', () => {
        const parts = (v: string) => v.split('.').map(Number);
        const newer = (a: string, b: string) => {
            const [x, y] = [parts(a), parts(b)];
            for (let i = 0; i < Math.max(x.length, y.length); i++) {
                if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
            }
            return false;
        };
        const version = edition(pkg, { beta: 3 }).version;
        assert.equal(version, '1.4.1.3');
        assert.ok(newer(version, '1.4.1') && newer('1.4.2', version));
    });

    test('refuses a beta build number that is not a whole number', () => {
        for (const bad of [NaN, -1, 1.5]) assert.throws(() => edition(pkg, { beta: bad }));
    });
});
