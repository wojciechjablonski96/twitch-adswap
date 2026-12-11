// Builds dist/twitch-adswap.user.js, dist/twitch-adswap-ublock.js and the browser extension packages
// (dist/twitch-adswap-chrome.zip, dist/twitch-adswap-firefox.zip) from src/.
//
// 1. src/worker/main.ts is bundled first; its code becomes a string constant.
// 2. src/page/main.ts is bundled with that string (__WORKER_CODE__) inlined.
// 3. The page bundle gets the userscript header, or the uBO resource header, or goes into an extension
//    as a content script that runs in the page (world MAIN), like the userscript.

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

interface PackageJson {
    version: string;
    description: string;
    license: string;
    homepage: string;
    bugs: { url: string };
}

export interface BuildOptions {
    /** Development build: debug logging on, no auto-update URLs. */
    dev?: boolean;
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

export function userscriptHeader(pkg: PackageJson, dev: boolean): string {
    const download = `${pkg.homepage}/releases/latest/download/${USERSCRIPT_FILE}`;
    const fields: [string, string][] = [
        ['name', dev ? 'Twitch AdSwap (dev)' : 'Twitch AdSwap'],
        ['namespace', pkg.homepage],
        ['version', pkg.version],
        ['description', pkg.description],
        ['icon', `data:image/png;base64,${iconPng(USERSCRIPT_ICON_SIZE).toString('base64')}`],
        ['license', pkg.license],
        ['homepageURL', pkg.homepage],
        ['supportURL', pkg.bugs.url],
        ...(dev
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
export function extensionManifest(pkg: PackageJson, browser: Browser, dev: boolean): Record<string, unknown> {
    return {
        manifest_version: 3,
        name: dev ? 'Twitch AdSwap (dev)' : 'Twitch AdSwap',
        version: pkg.version,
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

export async function build({ dev = false }: BuildOptions = {}): Promise<BuildResult> {
    const pkg = JSON.parse(await readFile(root('package.json'), 'utf8')) as PackageJson;
    const debug = { __DEBUG__: String(dev) };

    const workerCode = await bundle('src/worker/main.ts', false, debug);
    const workerMinified = await bundle('src/worker/main.ts', true, debug);

    const page = (worker: string, minify: boolean) =>
        bundle('src/page/main.ts', minify, {
            ...debug,
            __WORKER_CODE__: JSON.stringify(worker),
            __VERSION__: JSON.stringify(pkg.version),
        });

    // The userscript and the extensions stay readable (stores review them); the uBO resource is minified.
    const readable = await page(workerCode, false);
    const icons = Object.fromEntries(ICON_SIZES.map((size) => [extensionIcon(size), iconPng(size)]));
    const extension = (browser: Browser) => ({
        'manifest.json': JSON.stringify(extensionManifest(pkg, browser, dev), null, 2) + '\n',
        [EXTENSION_SCRIPT]: readable,
        ...icons,
    });
    return {
        userscript: userscriptHeader(pkg, dev) + '\n' + readable,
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
    await writeDist(await build({ dev: process.argv.includes('--dev') }));
    const zips = BROWSERS.map((browser) => `dist/${extensionZip(browser)}`).join(', ');
    console.log(`built dist/${USERSCRIPT_FILE}, dist/${UBLOCK_FILE}, ${zips}`);
}
