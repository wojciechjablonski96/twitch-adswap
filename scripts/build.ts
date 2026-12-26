// Builds dist/twitch-adswap.user.js, dist/twitch-adswap-ublock.js and the browser extension packages
// (dist/twitch-adswap-chrome.zip, dist/twitch-adswap-firefox.zip) from src/.
//
// 1. src/worker/main.ts is bundled first; its code becomes a string constant.
// 2. src/page/main.ts is bundled with that string (__WORKER_CODE__) inlined.
// 3. The page bundle gets the userscript header, or the uBO resource header, or goes into an extension
//    as a content script that runs in the page (world MAIN), like the userscript.
//
// `--beta <n>` builds the beta channel instead: version `<package version>.<n>`, and a userscript that
// updates from the `beta` pre-release (see BETA_TAG).

import * as esbuild from 'esbuild';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ICON_SIZES, iconPng } from './icon.ts';
import { zip } from './zip.ts';

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export const DIST_DIR = root('dist');
export const USERSCRIPT_FILE = 'twitch-adswap.user.js';
export const UBLOCK_FILE = 'twitch-adswap-ublock.js';
export const UBLOCK_RESOURCE = 'twitch-adswap.js';
export const UBLOCK_ALIAS = 'tas.js';
export const BROWSERS = ['chrome', 'firefox'] as const;
export type Browser = (typeof BROWSERS)[number];
/** The packages to upload to the Chrome Web Store / Edge Add-ons and to Firefox Add-ons. */
export const extensionZip = (browser: Browser) => `twitch-adswap-${browser}.zip`;
/** The same files, unpacked, to load in the browser while developing. */
export const extensionDir = (browser: Browser) => `extension-${browser}`;
export const EXTENSION_SCRIPT = 'twitch-adswap.js';
export const extensionIcon = (size: number) => `icons/${size}.png`;
/** Firefox identifies the add-on by this id: it must never change once published. */
export const GECKO_ID = 'twitch-adswap@wojciechjablonski96';
/** First Firefox with `data_collection_permissions` (AMO requires it); content scripts in world MAIN came in 128. */
export const FIREFOX_MIN_VERSION = '140.0';
/** The package description speaks of the userscript and the scriptlet; the stores allow 132 characters. */
export const EXTENSION_DESCRIPTION =
    'Blocks Twitch stitched ads by switching the player to an ad-free copy of the stream';

export interface PackageJson {
    version: string;
    description: string;
    license: string;
    homepage: string;
    bugs: { url: string };
}

/** The GitHub pre-release (and its tag) that CI moves to each commit on main, with the beta builds. */
export const BETA_TAG = 'beta';

export interface BuildOptions {
    /** Development build: debug logging on, no auto-update URLs. */
    dev?: boolean;
    /**
     * Beta build number (CI's run number, which only grows): the version becomes `<package version>.<beta>`, above
     * the last release and below the next one, and the userscript updates from the `BETA_TAG` pre-release.
     */
    beta?: number;
}

/** What tells the builds of a channel apart. */
export interface Edition {
    /** The name people see on the extensions. */
    name: string;
    /** The userscript's `@name`. Script managers identify a script by it (with `@namespace`): do not change it. */
    userscriptName: string;
    version: string;
    /** The release URL the userscript updates from (`…/latest/download` or `…/download/beta`), null for none. */
    downloads: string | null;
}

export function edition(pkg: PackageJson, { dev = false, beta }: BuildOptions = {}): Edition {
    const names = (suffix = '') => ({
        name: `AdSwap for Twitch${suffix}`,
        userscriptName: `Twitch AdSwap${suffix}`,
    });
    if (dev) return { ...names(' (dev)'), version: pkg.version, downloads: null };
    if (beta !== undefined) {
        if (!Number.isInteger(beta) || beta < 0) throw new Error(`bad beta build number: ${beta}`);
        return {
            ...names(' (beta)'),
            version: `${pkg.version}.${beta}`,
            downloads: `${pkg.homepage}/releases/download/${BETA_TAG}`,
        };
    }
    return { ...names(), version: pkg.version, downloads: `${pkg.homepage}/releases/latest/download` };
}

export interface BuildResult {
    userscript: string;
    ublock: string;
    /** The files of each browser extension: path inside the package → content. */
    extensions: Record<Browser, Record<string, string | Uint8Array>>;
    /** Unminified worker code, exposed for tests. */
    workerCode: string;
}

async function bundle(entry: string, minify: boolean, define: Record<string, string>): Promise<string> {
    const result = await esbuild.build({
        entryPoints: [root(entry)],
        bundle: true,
        write: false,
        format: 'iife',
        target: 'es2020',
        charset: 'utf8',
        legalComments: 'none',
        minify,
        define,
    });
    return result.outputFiles[0]!.text;
}

/** Size of the userscript icon (`@icon`), inlined as a PNG data URI so it needs no hosting. */
export const USERSCRIPT_ICON_SIZE = 64;

export function userscriptHeader(pkg: PackageJson, ed: Edition): string {
    const download = `${ed.downloads}/${USERSCRIPT_FILE}`;
    const fields: [string, string][] = [
        ['name', ed.userscriptName],
        ['namespace', pkg.homepage],
        ['version', ed.version],
        ['description', pkg.description],
        ['icon', `data:image/png;base64,${iconPng(USERSCRIPT_ICON_SIZE).toString('base64')}`],
        ['license', pkg.license],
        ['homepageURL', pkg.homepage],
        ['supportURL', pkg.bugs.url],
        ...(ed.downloads === null
            ? []
            : ([
                  ['updateURL', download],
                  ['downloadURL', download],
              ] as [string, string][])),
        ['match', '*://*.twitch.tv/*'],
        ['run-at', 'document-start'],
        ['inject-into', 'page'],
        ['grant', 'none'],
    ];
    const lines = fields.map(([key, value]) => `// @${key.padEnd(12)} ${value}`);
    return ['// ==UserScript==', ...lines, '// ==/UserScript==', ''].join('\n');
}

/** Manifest V3 of the extension: the page script runs at document start in the page itself, in every frame. */
export function extensionManifest(pkg: PackageJson, browser: Browser, ed: Edition): Record<string, unknown> {
    return {
        manifest_version: 3,
        name: ed.name,
        version: ed.version,
        description: EXTENSION_DESCRIPTION,
        homepage_url: pkg.homepage,
        icons: Object.fromEntries(ICON_SIZES.map((size) => [String(size), extensionIcon(size)])),
        content_scripts: [
            {
                matches: ['*://*.twitch.tv/*'],
                js: [EXTENSION_SCRIPT],
                run_at: 'document_start',
                world: 'MAIN',
                all_frames: true,
            },
        ],
        ...(browser === 'firefox' && {
            browser_specific_settings: {
                gecko: {
                    id: GECKO_ID,
                    strict_min_version: FIREFOX_MIN_VERSION,
                    data_collection_permissions: { required: ['none'] },
                },
            },
        }),
    };
}

/**
 * uBO reads user resources line by line: a resource starts with "/// <name>" and
 * ends at the first blank line, and "{{1}}"-style placeholders are scriptlet arguments.
 */
export function ublockResource(code: string): string {
    if (/\{\{\d+\}\}/.test(code)) throw new Error('code contains a uBO scriptlet placeholder like {{1}}');
    const lines = code.split('\n').filter((line) => line.trim() !== '');
    return [`/// ${UBLOCK_RESOURCE}`, `/// alias ${UBLOCK_ALIAS}`, ...lines].join('\n') + '\n';
}

export async function build(options: BuildOptions = {}): Promise<BuildResult> {
    const { dev = false } = options;
    const pkg = JSON.parse(await readFile(root('package.json'), 'utf8')) as PackageJson;
    const ed = edition(pkg, options);
    const debug = { __DEBUG__: String(dev) };

    const workerCode = await bundle('src/worker/main.ts', false, debug);
    const workerMinified = await bundle('src/worker/main.ts', true, debug);

    const page = (worker: string, minify: boolean) =>
        bundle('src/page/main.ts', minify, {
            ...debug,
            __WORKER_CODE__: JSON.stringify(worker),
            __VERSION__: JSON.stringify(ed.version),
        });

    // The userscript and the extensions stay readable (stores review them); the uBO resource is minified.
    const readable = await page(workerCode, false);
    const icons = Object.fromEntries(ICON_SIZES.map((size) => [extensionIcon(size), iconPng(size)]));
    const extension = (browser: Browser) => ({
        'manifest.json': JSON.stringify(extensionManifest(pkg, browser, ed), null, 2) + '\n',
        [EXTENSION_SCRIPT]: readable,
        ...icons,
    });
    return {
        userscript: userscriptHeader(pkg, ed) + '\n' + readable,
        ublock: ublockResource(await page(workerMinified, true)),
        extensions: { chrome: extension('chrome'), firefox: extension('firefox') },
        workerCode,
    };
}

export async function writeDist(result: BuildResult): Promise<void> {
    await mkdir(DIST_DIR, { recursive: true });
    await writeFile(`${DIST_DIR}/${USERSCRIPT_FILE}`, result.userscript);
    await writeFile(`${DIST_DIR}/${UBLOCK_FILE}`, result.ublock);
    for (const browser of BROWSERS) {
        const files = result.extensions[browser];
        await writeFile(`${DIST_DIR}/${extensionZip(browser)}`, zip(files));
        const dir = `${DIST_DIR}/${extensionDir(browser)}`;
        await rm(dir, { recursive: true, force: true });
        await mkdir(`${dir}/icons`, { recursive: true });
        for (const [path, content] of Object.entries(files)) await writeFile(`${dir}/${path}`, content);
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const beta = process.argv.indexOf('--beta');
    await writeDist(
        await build({
            dev: process.argv.includes('--dev'),
            beta: beta === -1 ? undefined : Number(process.argv[beta + 1]),
        }),
    );
    const zips = BROWSERS.map((browser) => `dist/${extensionZip(browser)}`).join(', ');
    console.log(`built dist/${USERSCRIPT_FILE}, dist/${UBLOCK_FILE}, ${zips}`);
}
