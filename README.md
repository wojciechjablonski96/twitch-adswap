# Twitch AdSwap

Userscript che blocca le pubblicità "stitched" di Twitch, con lo stesso approccio di
`pixeltris/TwitchAdSolutions` (vaft / video-swap).

## Come funziona

1. Il player di Twitch scarica le playlist HLS dentro un Web Worker. Lo script sostituisce
   `window.Worker`: quando Twitch crea il worker del player, ne legge il sorgente e ci antepone
   un hook di `fetch`.
2. L'hook legge la playlist master (`usher.ttvnw.net/api/channel/hls/<canale>.m3u8`) e registra
   le qualità disponibili.
3. A ogni aggiornamento della playlist media (circa ogni 2 secondi) controlla se ci sono marcatori
   pubblicitari (`stitched`, `twitch-stitched-ad`, ...).
4. Se trova una pubblicità, chiede a GQL un nuovo `PlaybackAccessToken` con un altro `playerType`
   (`embed`, `popout`, `autoplay`, ...). Spesso quel flusso non ha pubblicità, e il player riceve
   quella playlist al posto dell'originale.
5. Se tutti i flussi di backup hanno pubblicità, rimuove i segmenti pubblicitari. In quel caso il
   video può restare fermo per la durata della pubblicità, ma lo spot non viene mostrato.

Il thread principale cattura anche gli header che il sito usa per GQL (`Client-Integrity`,
`X-Device-Id`, ...) e li passa al worker, così le richieste di backup vengono accettate.

## Installazione

1. Installa **Violentmonkey** o **Tampermonkey**.
2. Crea un nuovo script e incolla il contenuto di `twitch-adswap.user.js`.
3. Ricarica Twitch.

Con uBlock Origin attivo non servono altre regole per Twitch. Disattiva però altri script o
estensioni anti-pubblicità per Twitch, perché anche loro sostituiscono `Worker`.

## Configurazione

Le opzioni si trovano nell'oggetto `CONFIG` all'inizio dello script:

| Opzione | Significato |
|---|---|
| `backupPlayers` | I tipi di player da provare, in ordine |
| `adMarkers` | Le stringhe che identificano una pubblicità nella playlist |
| `sendAuthorization` | Usa il tuo login anche per il flusso di backup (predefinito: no) |
| `showBanner` | Mostra un avviso sul player durante le pubblicità |
| `debug` | Scrive log dettagliati nella console |

## Limiti

- Twitch cambia spesso questi meccanismi. Se le pubblicità tornano, prova prima a cambiare
  l'ordine di `backupPlayers` o ad aggiungere nuovi marcatori.
- Il flusso di backup può avere una qualità più bassa, per esempio 720p invece di 1080p60.
- Al passaggio tra il flusso originale e quello di backup può esserci un breve scatto.
- Le VOD non sono gestite, ma di solito non hanno pubblicità inserite nel flusso.

## Sviluppo

Serve Node 18 o successivo; non ci sono dipendenze da installare.

```sh
npm run lint   # controllo della sintassi
npm test       # test del worker con playlist simulate
```

La CI su GitHub Actions esegue gli stessi comandi a ogni push su `main` e a ogni pull request.
