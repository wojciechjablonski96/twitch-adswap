// Development loop: rebuilds on every change in src/ and serves dist/ on localhost.
// Install http://127.0.0.1:<port>/twitch-adswap.user.js in Violentmonkey once and
// enable "Track local file": every save is picked up after a Twitch reload.

import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build, DIST_DIR, UBLOCK_FILE, USERSCRIPT_FILE, writeDist } from './build.ts';

const PORT = Number(process.env.PORT ?? 8787);
const SRC_DIR = fileURLToPath(new URL('../src', import.meta.url));

async function rebuild(): Promise<void> {
    const started = Date.now();
    try {
        await writeDist(await build({ dev: true }));
        console.log(`[dev] built in ${Date.now() - started} ms`);
    } catch (err) {
        console.error('[dev] build failed:', err instanceof Error ? err.message : err);
    }
}

let pending: NodeJS.Timeout | undefined;
watch(SRC_DIR, { recursive: true }, () => {
    clearTimeout(pending);
    pending = setTimeout(rebuild, 100);
});

createServer(async (req, res) => {
    console.log(
        `[dev] ${new Date().toISOString().slice(11, 19)} ${req.method} ${req.url} (${req.headers['user-agent'] ?? '?'})`,
    );
    const file = [USERSCRIPT_FILE, UBLOCK_FILE].find((name) => req.url === `/${name}`);
    if (!file) {
        res.writeHead(404).end();
        return;
    }
    try {
        const body = await readFile(`${DIST_DIR}/${file}`);
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(body);
    } catch {
        res.writeHead(503).end('not built yet');
    }
}).listen(PORT, '127.0.0.1', () => {
    console.log(`[dev] userscript: http://127.0.0.1:${PORT}/${USERSCRIPT_FILE}`);
    console.log(`[dev] uBO resource: http://127.0.0.1:${PORT}/${UBLOCK_FILE}`);
});

await rebuild();
