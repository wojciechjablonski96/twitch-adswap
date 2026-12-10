'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { workerInit } = require('../twitch-adswap.user.js');

const MASTER =
    '#EXTM3U\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080,FRAME-RATE=60.000,VIDEO="chunked"\n' +
    'https://weaver/main1080.m3u8\n';

const BACKUP_MASTER =
    '#EXTM3U\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,FRAME-RATE=30.000,VIDEO="720p30"\n' +
    'https://weaver/backup720.m3u8\n';

const AD_PLAYLIST =
    '#EXTM3U\n' +
    '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n' +
    '#EXT-X-PROGRAM-DATE-TIME:a\n' +
    '#EXTINF:2.000,Amazon\n' +
    'https://ad.ts\n' +
    '#EXT-X-PROGRAM-DATE-TIME:b\n' +
    '#EXTINF:2.000,live\n' +
    'https://live.ts\n' +
    '#EXT-X-TWITCH-PREFETCH:https://ad2.ts';

const CLEAN_PLAYLIST = '#EXTM3U\n#EXTINF:2.000,live\nhttps://clean.ts';

// Crea un finto ambiente worker con un fetch che simula Twitch.
function setup({ backupHasAds = false, mainHasAds = true } = {}) {
    const messages = [];
    const requests = [];
    global.self = {
        postMessage: (m) => messages.push(m.__adswap),
        addEventListener() {},
        fetch: async (input) => {
            const url = String(input);
            requests.push(url);
            if (url.includes('gql.twitch.tv')) {
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: 'v', signature: 's' } } }));
            }
            if (url.includes('usher.ttvnw.net')) return new Response(url.includes('sig=s') ? BACKUP_MASTER : MASTER);
            if (url.includes('main1080')) return new Response(mainHasAds ? AD_PLAYLIST : CLEAN_PLAYLIST);
            if (url.includes('backup720')) return new Response(backupHasAds ? AD_PLAYLIST : CLEAN_PLAYLIST);
            return new Response('', { status: 404 });
        },
    };
    workerInit({
        clientId: 'test',
        backupPlayers: [{ playerType: 'embed', platform: 'web' }],
        adMarkers: ['stitched'],
        sendAuthorization: false,
        debug: false,
    });
    return { messages, requests };
}

async function get(url) {
    return (await self.fetch(url)).text();
}

const USHER = 'https://usher.ttvnw.net/api/channel/hls/somechannel.m3u8?sig=orig&token=orig';

test('senza pubblicità la playlist passa invariata', async () => {
    const { messages } = setup({ mainHasAds: false });
    await get(USHER);
    assert.strictEqual(await get('https://weaver/main1080.m3u8'), CLEAN_PLAYLIST);
    assert.deepStrictEqual(messages, []);
});

test('con pubblicità usa il flusso di backup pulito', async () => {
    const { messages, requests } = setup();
    await get(USHER);
    assert.strictEqual(await get('https://weaver/main1080.m3u8'), CLEAN_PLAYLIST);
    assert.deepStrictEqual(messages, ['ad-start', 'ad-swapped']);
    const backupUsher = requests.find((u) => u.includes('sig=s'));
    assert.ok(backupUsher.includes('/hls/somechannel.m3u8'));
});

test('se anche il backup ha pubblicità rimuove i segmenti pubblicitari', async () => {
    const { messages } = setup({ backupHasAds: true });
    await get(USHER);
    const out = await get('https://weaver/main1080.m3u8');
    assert.ok(!out.includes('https://ad.ts'));
    assert.ok(!out.includes('PREFETCH'));
    assert.ok(!out.includes('PROGRAM-DATE-TIME:a'));
    assert.ok(out.includes('https://live.ts'));
    assert.deepStrictEqual(messages, ['ad-start', 'ad-stripped']);
});

test('le richieste non Twitch passano al fetch originale', async () => {
    const { requests } = setup();
    const res = await self.fetch('https://example.com/x');
    assert.strictEqual(res.status, 404);
    assert.deepStrictEqual(requests, ['https://example.com/x']);
});
