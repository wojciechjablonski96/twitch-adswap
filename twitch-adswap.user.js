// ==UserScript==
// @name         Twitch AdSwap
// @namespace    local.twitch-adswap
// @version      0.1.0
// @description  Quando Twitch inserisce pubblicità nel flusso HLS, la sostituisce con un flusso di backup senza pubblicità; se non ci riesce, rimuove i segmenti pubblicitari.
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // ------------------------------------------------------------------
    // Configurazione
    // ------------------------------------------------------------------
    const CONFIG = {
        // Client-ID pubblico del sito web di Twitch.
        clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        // Tipi di player provati, in ordine, per ottenere un flusso senza pubblicità.
        backupPlayers: [
            { playerType: 'embed', platform: 'web' },
            { playerType: 'popout', platform: 'web' },
            { playerType: 'autoplay', platform: 'android' },
            { playerType: 'picture-by-picture', platform: 'web' },
        ],
        // Marcatori che indicano una pubblicità "stitched" nella playlist.
        adMarkers: ['stitched', 'twitch-stitched-ad', 'X-TV-TWITCH-AD'],
        // Se true, la richiesta di backup usa anche il tuo token OAuth (di solito è meglio di no).
        sendAuthorization: false,
        // Mostra un piccolo avviso sul player durante una pausa pubblicitaria.
        showBanner: true,
        debug: false,
    };

    // In Node (test) esporta solo il codice del worker, senza toccare nulla.
    if (typeof window === 'undefined') {
        module.exports = { workerInit, CONFIG };
        return;
    }

    if (window.__twitchAdSwapInstalled) return;
    window.__twitchAdSwapInstalled = true;

    // ------------------------------------------------------------------
    // Codice eseguito DENTRO il worker video di Twitch.
    // Deve essere autosufficiente: viene serializzato con toString().
    // ------------------------------------------------------------------
    function workerInit(CONFIG) {
        const realFetch = self.fetch;
        const streamsByMediaUrl = new Map(); // URL playlist media -> info stream
        let gqlHeaders = {};

        const log = (...a) => { if (CONFIG.debug) console.log('[AdSwap/worker]', ...a); };
        const notify = (type, extra) => self.postMessage(Object.assign({ __adswap: type }, extra || {}));

        self.addEventListener('message', (e) => {
            const d = e.data;
            if (d && typeof d === 'object' && d.__adswap) {
                if (d.__adswap === 'headers') gqlHeaders = d.headers || {};
                e.stopImmediatePropagation();
            }
        });

        function parseAttrs(line) {
            const res = {};
            const s = line.slice(line.indexOf(':') + 1);
            const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
            let m;
            while ((m = re.exec(s))) res[m[1]] = m[2].replace(/^"|"$/g, '');
            return res;
        }

        function parseMaster(text) {
            const lines = text.split('\n');
            const variants = [];
            for (let i = 0; i < lines.length; i++) {
                if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
                const a = parseAttrs(lines[i]);
                const url = (lines[i + 1] || '').trim();
                if (!url || url.startsWith('#')) continue;
                const height = parseInt((a.RESOLUTION || '').split('x')[1], 10) || 0;
                variants.push({ url, height, frameRate: parseFloat(a['FRAME-RATE']) || 0, name: a.VIDEO || '' });
            }
            return variants;
        }

        function hasAds(text) {
            return CONFIG.adMarkers.some((m) => text.includes(m));
        }

        function pickVariant(variants, wanted) {
            if (!variants.length) return null;
            if (!wanted) return variants[0];
            const exact = variants.find((v) => v.height === wanted.height && Math.round(v.frameRate) === Math.round(wanted.frameRate));
            if (exact) return exact;
            return variants.slice().sort((a, b) => Math.abs(a.height - wanted.height) - Math.abs(b.height - wanted.height))[0];
        }

        // Rimuove i segmenti pubblicitari (EXTINF senza titolo "live") e i prefetch.
        function stripAds(text) {
            const lines = text.split('\n');
            const out = [];
            for (let i = 0; i < lines.length; i++) {
                const l = lines[i];
                if (l.startsWith('#EXTINF') && !l.includes(',live')) {
                    if (out.length && out[out.length - 1].startsWith('#EXT-X-PROGRAM-DATE-TIME')) out.pop();
                    i++; // salta anche la riga con l'URL del segmento
                    continue;
                }
                if (l.startsWith('#EXT-X-TWITCH-PREFETCH:')) continue;
                out.push(l);
            }
            return out.join('\n');
        }

        const ACCESS_TOKEN_QUERY = 'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) {    value    signature   authorization { isForbidden forbiddenReasonCode }   __typename  }  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) {    value    signature   __typename  }}';

        async function getAccessToken(channel, backup) {
            const headers = { 'Client-ID': CONFIG.clientId, 'Content-Type': 'text/plain;charset=UTF-8' };
            for (const k of ['Client-Integrity', 'X-Device-Id', 'Client-Version', 'Client-Session-Id']) {
                if (gqlHeaders[k]) headers[k] = gqlHeaders[k];
            }
            if (CONFIG.sendAuthorization && gqlHeaders.Authorization) headers.Authorization = gqlHeaders.Authorization;
            const res = await realFetch('https://gql.twitch.tv/gql', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    operationName: 'PlaybackAccessToken_Template',
                    query: ACCESS_TOKEN_QUERY,
                    variables: { isLive: true, login: channel, isVod: false, vodID: '', playerType: backup.playerType, platform: backup.platform },
                }),
            });
            if (!res.ok) return null;
            const json = await res.json();
            const tok = json && json.data && json.data.streamPlaybackAccessToken;
            return tok && tok.value && tok.signature ? tok : null;
        }

        async function getBackupVariants(info, backup) {
            const key = backup.playerType;
            if (info.backupVariants[key]) return info.backupVariants[key];
            const tok = await getAccessToken(info.channel, backup);
            if (!tok) return null;
            const u = new URL('https://usher.ttvnw.net/api/channel/hls/' + info.channel + '.m3u8');
            info.usherParams.forEach((v, k) => u.searchParams.set(k, v));
            u.searchParams.set('sig', tok.signature);
            u.searchParams.set('token', tok.value);
            const res = await realFetch(u.href);
            if (!res.ok) return null;
            const variants = parseMaster(await res.text());
            if (!variants.length) return null;
            info.backupVariants[key] = variants;
            return variants;
        }

        async function getCleanBackupPlaylist(info, wanted) {
            // Prova prima il tipo di player che ha funzionato l'ultima volta.
            const order = CONFIG.backupPlayers.slice().sort((a, b) =>
                (b.playerType === info.lastGoodPlayer) - (a.playerType === info.lastGoodPlayer));
            for (const backup of order) {
                try {
                    const variants = await getBackupVariants(info, backup);
                    if (!variants) continue;
                    const v = pickVariant(variants, wanted);
                    const res = await realFetch(v.url);
                    if (!res.ok) { delete info.backupVariants[backup.playerType]; continue; }
                    const text = await res.text();
                    if (!hasAds(text)) {
                        if (info.lastGoodPlayer !== backup.playerType) log('backup senza pubblicità:', backup.playerType, v.height + 'p');
                        info.lastGoodPlayer = backup.playerType;
                        return text;
                    }
                } catch (err) {
                    log('backup fallito', backup.playerType, err);
                }
            }
            return null;
        }

        async function processMediaPlaylist(url, text) {
            const info = streamsByMediaUrl.get(url);
            if (!hasAds(text)) {
                if (info.inAd) {
                    info.inAd = false;
                    info.backupVariants = {};
                    notify('ad-end', { channel: info.channel });
                }
                return text;
            }
            if (!info.inAd) {
                info.inAd = true;
                info.backupVariants = {}; // token freschi per ogni pausa pubblicitaria
                notify('ad-start', { channel: info.channel });
            }
            const wanted = info.variants.find((v) => v.url === url);
            const backup = await getCleanBackupPlaylist(info, wanted);
            if (backup) {
                notify('ad-swapped', { channel: info.channel, playerType: info.lastGoodPlayer });
                return backup;
            }
            notify('ad-stripped', { channel: info.channel });
            return stripAds(text);
        }

        function textResponse(res, text) {
            const headers = new Headers(res.headers);
            headers.delete('content-length');
            headers.delete('content-encoding');
            return new Response(text, { status: res.status, statusText: res.statusText, headers });
        }

        self.fetch = async function (input, init) {
            const url = typeof input === 'string' ? input : (input && input.url) || String(input);

            // Playlist master del canale live
            const master = url.match(/usher\.ttvnw\.net\/api\/channel\/hls\/([^/.?]+)\.m3u8/);
            if (master) {
                const res = await realFetch(input, init);
                if (!res.ok) return res;
                const text = await res.text();
                const info = {
                    channel: master[1].toLowerCase(),
                    usherParams: new URL(url).searchParams,
                    variants: parseMaster(text),
                    backupVariants: {},
                    lastGoodPlayer: null,
                    inAd: false,
                };
                for (const v of info.variants) streamsByMediaUrl.set(v.url, info);
                log('stream registrato', info.channel, info.variants.length, 'qualità');
                return textResponse(res, text);
            }

            // Playlist media (aggiornata ogni ~2 secondi)
            if (streamsByMediaUrl.has(url)) {
                const res = await realFetch(input, init);
                if (!res.ok) return res;
                const text = await processMediaPlaylist(url, await res.text());
                return textResponse(res, text);
            }

            return realFetch.apply(this, arguments);
        };
    }

    // ------------------------------------------------------------------
    // Thread principale
    // ------------------------------------------------------------------
    const log = (...a) => { if (CONFIG.debug) console.log('[AdSwap]', ...a); };
    const workers = new Set();
    const gqlHeaders = {};

    // 1) Cattura gli header che il sito usa con gql.twitch.tv (integrity, device id, ...),
    //    così il worker può chiedere token di backup che vengano accettati.
    const realFetch = window.fetch;
    window.fetch = function (input, init) {
        try {
            const url = typeof input === 'string' ? input : (input && input.url) || '';
            if (url.includes('gql.twitch.tv/gql')) {
                const h = (init && init.headers) || (input instanceof Request ? input.headers : null);
                if (h) {
                    const get = (k) => (h instanceof Headers ? h.get(k) : h[k] || h[k.toLowerCase()]);
                    let changed = false;
                    for (const k of ['Client-Integrity', 'X-Device-Id', 'Client-Version', 'Client-Session-Id', 'Authorization']) {
                        const v = get(k);
                        if (v && gqlHeaders[k] !== v) { gqlHeaders[k] = v; changed = true; }
                    }
                    if (changed) broadcastHeaders();
                }
            }
        } catch (e) { /* non bloccare mai il sito */ }
        return realFetch.apply(this, arguments);
    };

    function broadcastHeaders() {
        for (const w of workers) {
            try { w.postMessage({ __adswap: 'headers', headers: gqlHeaders }); } catch (e) { workers.delete(w); }
        }
    }

    // 2) Sostituisce Worker: quando Twitch crea il worker del player (blob: su twitch.tv)
    //    ne leggiamo il sorgente e anteponiamo il nostro hook di fetch.
    function readBlobSync(url) {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url, false);
        xhr.send();
        return xhr.responseText;
    }

    const RealWorker = window.Worker;
    class AdSwapWorker extends RealWorker {
        constructor(scriptURL, options) {
            let isTwitchWorker = false;
            try {
                const s = String(scriptURL);
                isTwitchWorker = s.startsWith('blob:') && new URL(s).hostname.endsWith('twitch.tv');
            } catch (e) { /* ignora */ }

            if (!isTwitchWorker) {
                super(scriptURL, options);
                return;
            }

            let src;
            try {
                const original = readBlobSync(String(scriptURL));
                src = '(' + workerInit.toString() + ')(' + JSON.stringify(CONFIG) + ');\n' + original;
            } catch (e) {
                console.warn('[AdSwap] impossibile leggere il worker, avvio senza filtro', e);
                super(scriptURL, options);
                return;
            }

            super(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), options);
            workers.add(this);
            this.addEventListener('message', (e) => {
                const d = e.data;
                if (d && typeof d === 'object' && d.__adswap) {
                    e.stopImmediatePropagation();
                    onWorkerEvent(d);
                }
            });
            if (Object.keys(gqlHeaders).length) this.postMessage({ __adswap: 'headers', headers: gqlHeaders });
            log('worker del player agganciato');
        }
        terminate() {
            workers.delete(this);
            return super.terminate();
        }
    }

    // Twitch (o altre estensioni) non devono poter ripristinare il Worker originale.
    Object.defineProperty(window, 'Worker', {
        configurable: false,
        get: () => AdSwapWorker,
        set: () => {},
    });

    // 3) Feedback visivo
    let banner = null;
    function onWorkerEvent(d) {
        switch (d.__adswap) {
            case 'ad-start':
                console.info('[AdSwap] pubblicità rilevata su', d.channel);
                setBanner('Pubblicità rilevata, cerco un flusso pulito…');
                break;
            case 'ad-swapped':
                setBanner('Pubblicità bloccata (flusso di backup: ' + d.playerType + ')');
                break;
            case 'ad-stripped':
                setBanner('Pubblicità rimossa: il video potrebbe bloccarsi per qualche secondo');
                break;
            case 'ad-end':
                console.info('[AdSwap] fine pubblicità su', d.channel);
                setBanner(null);
                break;
        }
    }

    function setBanner(text) {
        if (!CONFIG.showBanner) return;
        if (!text) {
            if (banner) banner.remove();
            banner = null;
            return;
        }
        const host = document.querySelector('.video-player__container, .video-player');
        if (!host) return;
        if (!banner || !banner.isConnected) {
            banner = document.createElement('div');
            banner.style.cssText = 'position:absolute;top:10px;left:10px;z-index:9999;padding:4px 10px;' +
                'border-radius:4px;background:rgba(0,0,0,.7);color:#fff;font:600 12px/1.4 sans-serif;pointer-events:none;';
            host.appendChild(banner);
        }
        banner.textContent = text;
    }
})();
