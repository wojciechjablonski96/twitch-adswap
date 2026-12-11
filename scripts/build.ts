// Builds dist/twitch-adswap.user.js and dist/twitch-adswap-ublock.js from src/.
//
// 1. src/worker/main.ts is bundled first; its code becomes a string constant.
// 2. src/page/main.ts is bundled with that string (__WORKER_CODE__) inlined.
// 3. The page bundle gets the userscript header, or the uBO resource header.

import * as esbuild from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export const DIST_DIR = root('dist');
export const USERSCRIPT_FILE = 'twitch-adswap.user.js';
export const UBLOCK_FILE = 'twitch-adswap-ublock.js';
export const UBLOCK_RESOURCE = 'twitch-adswap.js';
export const UBLOCK_ALIAS = 'tas.js';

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

export function userscriptHeader(pkg: PackageJson, dev: boolean): string {
    const download = `${pkg.homepage}/releases/latest/download/${USERSCRIPT_FILE}`;
    const fields: [string, string][] = [
        ['name', dev ? 'Twitch AdSwap (dev)' : 'Twitch AdSwap'],
        ['namespace', pkg.homepage],
        ['version', pkg.version],
        ['description', pkg.description],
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

    // The userscript stays readable (script stores review it); the uBO resource is minified.
    return {
        userscript: userscriptHeader(pkg, dev) + '\n' + (await page(workerCode, false)),
        ublock: ublockResource(await page(workerMinified, true)),
        workerCode,
    };
}

export async function writeDist(result: BuildResult): Promise<void> {
    await mkdir(DIST_DIR, { recursive: true });
    await writeFile(`${DIST_DIR}/${USERSCRIPT_FILE}`, result.userscript);
    await writeFile(`${DIST_DIR}/${UBLOCK_FILE}`, result.ublock);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    await writeDist(await build({ dev: process.argv.includes('--dev') }));
    console.log(`built dist/${USERSCRIPT_FILE} and dist/${UBLOCK_FILE}`);
}
