import assert from 'node:assert/strict';
import { describe, mock, test, type TestContext } from 'node:test';
import { DEFAULT_CONFIG, type Config } from '../src/config.ts';
import type { WorkerEvent } from '../src/messages.ts';
import {
    BYSTANDER_REFRESHES,
    GONE_MS,
    HEVC_RESTORE_MS,
    installWorkerHook,
    MAX_HEVC_RESTORES,
    MAX_HOLD_MS,
    MAX_MASTERS,
    MAX_RELOAD_ASKS,
    MAX_STALL_RELOADS,
    NEW_SESSIONS_MS,
    PRE_ROLL_WINDOW_MS,
    PROBE_MS,
    RELOAD_RETRY_MS,
    SEARCH_RETRY_MS,
    STALL_TIMEOUT_MS,
} from '../src/worker/hook.ts';
import { BACKUP_TIMEOUT_MS, BACKUP_WAIT_MS, MAX_BACKUP_LAG_MS } from '../src/worker/backup.ts';
import {
    AD_PLAYLIST,
    ADS_OVER_PLAYLIST,
    CLEAN_PLAYLIST,
    fakeScope,
    HEVC_MASTER,
    HEVC_MEDIA_URL,
    MAIN_MEDIA_URL,
    MASTER,
    text,
    USHER_URL,
    type FakeScope,
    type FakeTwitch,
} from './fixtures.ts';

// The pre-roll swap is on by default: off here, so that a pre-roll is shown whole unless a test turns it on.
const config: Config = {
    ...DEFAULT_CONFIG,
    backupPlayers: [
        { playerType: 'embed', platform: 'web' },
        { playerType: 'popout', platform: 'web' },
    ],
    prerollSwap: false,
};

/** True when the playlist lists `url` as a segment (an exact line, not a substring). */
function hasSegment(playlist: string, url: string): boolean {
    return playlist.split('\n').some((line) => line === url);
}

/** A playlist with no live segment left, as a while into an ad. */
const ALL_ADS_PLAYLIST = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');

async function hooked(overrides: Partial<FakeTwitch> = {}) {
    const scope = fakeScope(overrides);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    return scope;
}

test('without ads the playlist passes through unchanged', async () => {
    const scope = await hooked({ mainHasAds: false });
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, []);
});

test('with ads the clean backup stream is used', async () => {
    const scope = await hooked();
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);
    assert.deepEqual(scope.lastEvent, { __adswap: 'ad-swapped', channel: 'somechannel', playerType: 'embed' });

    const backupUsher = scope.twitch.requests.find((url) => url.includes('sig=s'));
    assert.ok(backupUsher?.startsWith('https://usher.ttvnw.net/api/channel/hls/somechannel.m3u8?'));
});

describe('a backup playlist with no segment', () => {
    const NO_SEGMENT = {
        'an empty body': '',
        'an HTML page': '<!DOCTYPE html><html><body>Sorry</body></html>',
        'a playlist with only its header': '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-MEDIA-SEQUENCE:5\n',
    };

    for (const [name, playlist] of Object.entries(NO_SEGMENT)) {
        test(`${name} is a failed backup: the next one is used`, async () => {
            const scope = await hooked({ backupPlaylists: { embed: playlist } });
            assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
            assert.deepEqual(scope.lastEvent, {
                __adswap: 'ad-swapped',
                channel: 'somechannel',
                playerType: 'popout',
            });
        });
    }

    test('the ads are stripped when no backup has a segment', async () => {
        const scope = await hooked({ backupPlaylists: { embed: '', popout: '' } });
        const playlist = await text(scope, MAIN_MEDIA_URL);
        assert.ok(hasSegment(playlist, 'https://live.ts'));
        assert.ok(!hasSegment(playlist, 'https://ad.ts'));
        assert.deepEqual(scope.events, ['ad-start', 'ad-stripped']);
    });

    test('a player whose backup loses its segments leaves it, as when the backup answers with an error', async () => {
        const scope = await hooked();
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        scope.twitch.backupPlaylists = { embed: '', popout: '' };
        assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://live.ts'));
        assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'reload-player', 'ad-stripped']);
    });
});

test('one player type on two platforms makes two backups, told apart by name', async () => {
    const scope = fakeScope({ adPlayerTypes: ['site'] });
    installWorkerHook(scope, {
        ...config,
        backupPlayers: [
            { playerType: 'site', platform: 'web' },
            { playerType: 'site', platform: 'ios', name: 'site-ios' },
        ],
    });
    await text(scope, USHER_URL);
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.lastEvent, { __adswap: 'ad-swapped', channel: 'somechannel', playerType: 'site-ios' });
    assert.deepEqual(
        scope.twitch.gqlBodies.map((body) => `${body.variables.playerType}/${body.variables.platform}`),
        ['site/web', 'site/ios'],
    );
});

test('the v2 usher API is handled, and backups use the same API version', async () => {
    const scope = fakeScope();
    installWorkerHook(scope, config);
    await text(scope, USHER_URL.replace('/api/channel/', '/api/v2/channel/'));
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);

    const backupUsher = scope.twitch.requests.find((url) => url.includes('sig=s'));
    assert.ok(backupUsher?.startsWith('https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8?'));
});

test('every backup gets its own playback session, not the page one', async () => {
    const scope = fakeScope({ adPlayerTypes: ['embed'] });
    installWorkerHook(scope, config);
    await text(scope, `${USHER_URL}&play_session_id=page`);
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);

    const sessions = scope.twitch.requests
        .filter((url) => url.includes('sig=s'))
        .map((url) => new URL(url).searchParams.get('play_session_id'));
    assert.equal(sessions.length, 2);
    for (const session of sessions) assert.match(session ?? '', /^[0-9a-f]{32}$/);
    assert.notEqual(sessions[0], sessions[1]);
});

test('without a playback session in the page request, backups do not add one', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    const backupUsher = scope.twitch.requests.find((url) => url.includes('sig=s'));
    assert.ok(backupUsher && !new URL(backupUsher).searchParams.has('play_session_id'));
});

/** A one-segment playlist whose segment starts `seconds` after 10:00:00 UTC on 2026-12-19. */
function timedPlaylist(seconds: number, segment: string, ad = false): string {
    const time = new Date(Date.parse('2026-12-19T10:00:00.000Z') + seconds * 1000).toISOString();
    return (
        '#EXTM3U\n' +
        (ad ? '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n' : '') +
        `#EXT-X-PROGRAM-DATE-TIME:${time}\n#EXTINF:2.000,${ad ? 'Amazon' : 'live'}\n${segment}`
    );
}

test('an ad-free backup too far behind the stream is passed over for the next one', async () => {
    const lag = MAX_BACKUP_LAG_MS / 1000;
    const scope = fakeScope({
        mainPlaylist: timedPlaylist(100, 'https://ad.ts', true),
        backupPlaylists: {
            embed: timedPlaylist(100 - lag - 1, 'https://late.ts'),
            popout: timedPlaylist(100 - lag, 'https://ontime.ts'),
        },
    });
    installWorkerHook(scope, { ...config, debug: true });
    await text(scope, USHER_URL);
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ontime.ts'));
    assert.deepEqual(scope.lastEvent, { __adswap: 'ad-swapped', channel: 'somechannel', playerType: 'popout' });
    assert.ok(scope.logs.some((line) => line.endsWith(`backup embed is ${lag + 1} s behind the stream`)));
});

test('when every ad-free backup is too far behind, the ads are stripped', async () => {
    const late = timedPlaylist(0, 'https://late.ts');
    const scope = await hooked({
        mainPlaylist: `${timedPlaylist(60, 'https://ad.ts', true)}\n#EXTINF:2.000,live\nhttps://live.ts`,
        backupPlaylists: { embed: late, popout: late },
    });
    const out = await text(scope, MAIN_MEDIA_URL);
    assert.ok(!hasSegment(out, 'https://late.ts'));
    assert.ok(!hasSegment(out, 'https://ad.ts'));
    assert.ok(hasSegment(out, 'https://live.ts'));
    assert.deepEqual(scope.events, ['ad-start', 'ad-stripped']);
});

test('if the backup has ads too, ad segments are stripped', async () => {
    const scope = await hooked({ backupHasAds: true });
    const out = await text(scope, MAIN_MEDIA_URL);
    assert.ok(!hasSegment(out, 'https://ad.ts'));
    assert.ok(hasSegment(out, 'https://live.ts'));
    assert.deepEqual(scope.events, ['ad-start', 'ad-stripped']);
    // every configured player type was tried
    assert.deepEqual(
        scope.twitch.gqlBodies.map((body) => body.variables.playerType),
        ['embed', 'popout'],
    );
});

test('the backups are all requested at once, not one after the other', async () => {
    const scope = await hooked({ backupHasAds: true });
    const before = scope.twitch.requests.length;
    await text(scope, MAIN_MEDIA_URL);
    const requests = scope.twitch.requests.slice(before);
    const lastToken = requests.length - 1 - [...requests].reverse().findIndex((url) => url.includes('gql.twitch.tv'));
    const firstPlaylist = requests.findIndex((url) => url.includes('backup.m3u8'));
    assert.equal(scope.twitch.gqlBodies.length, 2);
    assert.ok(lastToken < firstPlaylist, 'both tokens are requested before any backup playlist');
});

test('playlists asked for at once share the token request of each backup', async () => {
    const scope = await hooked({ backupHasAds: true });
    await Promise.all([text(scope, MAIN_MEDIA_URL), text(scope, MAIN_MEDIA_URL)]);
    assert.deepEqual(
        scope.twitch.gqlBodies.map((body) => body.variables.playerType),
        ['embed', 'popout'],
    );
});

test('a master reloaded while the backups are asked for shares their requests', async () => {
    const scope = await hooked({ backupHasAds: true });
    let answered = false;
    const first = text(scope, MAIN_MEDIA_URL).then((body) => ((answered = true), body));
    // The player loads the master again (quality change) before the backups answered.
    await text(scope, USHER_URL);
    assert.equal(answered, false, 'the master is loaded again while the backups are asked for');
    await Promise.all([first, text(scope, MAIN_MEDIA_URL)]);
    assert.deepEqual(
        scope.twitch.gqlBodies.map((body) => body.variables.playerType),
        ['embed', 'popout'],
    );
});

test('once no source was ad-free, the next refreshes look again only after SEARCH_RETRY_MS', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    const scope = await hooked({ backupHasAds: true });
    const backupRequests = () => scope.twitch.requests.filter((url) => url.includes('backup.m3u8')).length;
    await text(scope, MAIN_MEDIA_URL);
    const searched = backupRequests();
    assert.ok(searched > 0);

    // The refreshes that follow are stripped with no new request for the backups.
    t.mock.timers.tick(SEARCH_RETRY_MS - 1);
    assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.equal(backupRequests(), searched);

    // Then a new search, that finds the backup ad-free again.
    scope.twitch.backupHasAds = false;
    t.mock.timers.tick(1);
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.ok(backupRequests() > searched);
    assert.deepEqual(scope.events, ['ad-start', 'ad-stripped', 'ad-stripped', 'ad-swapped']);
});

test('if GQL refuses backup tokens, ad segments are stripped', async () => {
    const scope = await hooked({ gqlFails: true });
    assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.deepEqual(scope.events, ['ad-start', 'ad-stripped']);
});

test('the break ends on the live marker, while Twitch still keeps the ads in the playlist', async () => {
    const scope = await hooked({ gqlFails: true });
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.mainPlaylist = ADS_OVER_PLAYLIST;
    await text(scope, MAIN_MEDIA_URL);
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events, ['ad-start', 'ad-stripped', 'ad-end']);

    // A later ad, after the live marker, starts a new break.
    scope.twitch.mainPlaylist = ADS_OVER_PLAYLIST.replace(
        '#EXTINF:2.000,Amazon',
        '#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad",START-DATE="2026-12-15T20:05:00.000Z"\n#EXTINF:2.000,Amazon',
    );
    await text(scope, MAIN_MEDIA_URL);
    assert.equal(scope.events.at(-2), 'ad-start');
});

test('the end of an ad break is reported once', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.mainHasAds = false;
    await text(scope, MAIN_MEDIA_URL);
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-end']);
});

test('after the break the player stays on the backup, with no reload that would bring the ads back', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.mainHasAds = false;
    for (let i = 0; i < 3; i++) {
        const before = scope.twitch.requests.length;
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.ok(scope.twitch.requests.slice(before).some((url) => url.includes('backup.m3u8')));
    }
    // The backup gets ads after the break: they are stripped, with no notice (no ad-end would take it down).
    scope.twitch.backupHasAds = true;
    assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.deepEqual(scope.events.slice(-1), ['ad-end']);
    // The next break goes on on the same backup.
    scope.twitch.backupHasAds = false;
    scope.twitch.mainHasAds = true;
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-end', 'ad-start', 'ad-swapped']);
    assert.ok(!scope.events.includes('reload-player'));
});

test('the backups are kept when the player loads the master playlist of the channel again', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.mainHasAds = false;
    await text(scope, MAIN_MEDIA_URL);
    await text(scope, MAIN_MEDIA_URL);
    const tokens = () => scope.twitch.requests.filter((url) => url.includes('gql.twitch.tv')).length;
    const before = tokens();
    // A reload or a quality change: a fresh backup would start with a pre-roll of its own.
    await text(scope, USHER_URL);
    scope.twitch.mainHasAds = true;
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.equal(tokens(), before);
});

test('a player on a backup shown an ad cut short stays on that backup when the break ends', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    const scope = await hooked();
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    // Every backup gets ads, its own all ads: the player is held on its last live segment, then shown the ad.
    scope.twitch.backupHasAds = true;
    scope.twitch.backupPlaylists = { embed: AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon') };
    assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    t.mock.timers.tick(MAX_HOLD_MS);
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.equal(scope.events.at(-1), 'ad-shown');

    // The break ends: the page may reload the player for Twitch's ad UI, but until then it stays on the backup, not
    // on the original stream, which it would not play in line with what it has.
    scope.twitch.mainHasAds = false;
    scope.twitch.backupHasAds = false;
    scope.twitch.backupPlaylists = {};
    const before = scope.twitch.requests.length;
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events.slice(-2), ['ad-end', 'reload-player']);
    assert.ok(scope.twitch.requests.slice(before).some((url) => url.includes('backup.m3u8')));
});

test('a player shown the ad of its backup gets its own playlist once the break is over', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL); // moved to a backup
    scope.twitch.backupPlaylists = { embed: ALL_ADS_PLAYLIST, popout: ALL_ADS_PLAYLIST };
    await text(scope, MAIN_MEDIA_URL);
    t.mock.timers.tick(MAX_HOLD_MS);
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    scope.twitch.mainPlaylist = ADS_OVER_PLAYLIST;
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://live2.ts'));
    assert.deepEqual(scope.events.slice(-2), ['ad-end', 'reload-player']);
    assert.deepEqual(scope.lastEvent, { __adswap: 'reload-player', channel: 'somechannel', ifAdUi: true });
});

test('a player stays on a backup whose ads leave new live segments, or are over', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL); // moved to a backup
    scope.twitch.mainHasAds = false;
    for (const playlist of [AD_PLAYLIST, ADS_OVER_PLAYLIST, ADS_OVER_PLAYLIST]) {
        scope.twitch.backupPlaylists = { embed: playlist };
        const out = await text(scope, MAIN_MEDIA_URL);
        assert.ok(hasSegment(out, 'https://live.ts') && !hasSegment(out, 'https://ad.ts'));
    }
});

test('a player whose backup is lost after the break is reloaded on the original stream', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.mainHasAds = false;
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.backupFails = true;
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-end', 'reload-player']);
});

test('after a stripped ad break the player is not reloaded', async () => {
    const scope = await hooked({ gqlFails: true });
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.mainHasAds = false;
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events, ['ad-start', 'ad-stripped', 'ad-end']);
});

test('on an HEVC stream the player is reloaded on H.264 variants for the ad break', async () => {
    const scope = fakeScope();
    const twitchFetch = scope.fetch;
    scope.fetch = (input, init) =>
        String(input).includes('sig=orig') ? Promise.resolve(new Response(HEVC_MASTER)) : twitchFetch(input, init);
    installWorkerHook(scope, config);
    assert.equal(await text(scope, USHER_URL), HEVC_MASTER);

    // An ad on the HEVC variant: ask for a reload, and only strip the ads meanwhile (no H.264 backup in an HEVC
    // player), also on the refreshes before the reload lands.
    for (let i = 0; i < 2; i++) {
        const stripped = await text(scope, HEVC_MEDIA_URL);
        assert.ok(!hasSegment(stripped, 'https://ad.ts') && hasSegment(stripped, 'https://live.ts'));
    }
    assert.equal(scope.twitch.gqlBodies.length, 0);
    assert.deepEqual(scope.events, ['ad-start', 'reload-player', 'ad-stripped', 'ad-stripped']);

    // The reloaded player gets the H.264 master, and the ad break carries on (no second ad-start).
    const avcMaster = await text(scope, USHER_URL);
    assert.ok(!avcMaster.includes('hvc1'));
    assert.ok(avcMaster.includes(MAIN_MEDIA_URL + ' '));
    assert.equal(await text(scope, MAIN_MEDIA_URL + ' '.repeat(3)), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events.slice(-1), ['ad-swapped']);
    assert.equal(scope.events.filter((e) => e === 'reload-player').length, 1);

    // After the break the player stays on the H.264 variants: a reload would bring the ads back.
    scope.twitch.mainHasAds = false;
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events.slice(-1), ['ad-end']);
    assert.ok(!(await text(scope, USHER_URL)).includes('hvc1'));
});

test('a reload the page did not carry out is asked again while the player fetches its old playlists', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    const scope = fakeScope();
    const twitchFetch = scope.fetch;
    scope.fetch = (input, init) =>
        String(input).includes('sig=orig') ? Promise.resolve(new Response(HEVC_MASTER)) : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    const reloads = () => scope.events.filter((e) => e === 'reload-player').length;

    // An ad on the HEVC variant: a reload to the H.264 variants is asked, but the player is not reloaded (paused, or
    // not found by the page). It keeps fetching its HEVC playlist.
    await text(scope, HEVC_MEDIA_URL);
    assert.equal(reloads(), 1);
    t.mock.timers.tick(RELOAD_RETRY_MS - 1);
    await text(scope, HEVC_MEDIA_URL);
    assert.equal(reloads(), 1);
    t.mock.timers.tick(1);
    await text(scope, HEVC_MEDIA_URL);
    assert.equal(reloads(), 2);

    // Asked a few times at most.
    for (let i = 0; i < MAX_RELOAD_ASKS * 2; i++) {
        t.mock.timers.tick(RELOAD_RETRY_MS);
        await text(scope, HEVC_MEDIA_URL);
    }
    assert.equal(reloads(), MAX_RELOAD_ASKS);
});

test('an HEVC player that was not reloaded for a break is asked to reload again in the next one', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    const scope = fakeScope();
    const twitchFetch = scope.fetch;
    scope.fetch = (input, init) =>
        String(input).includes('sig=orig') ? Promise.resolve(new Response(HEVC_MASTER)) : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    // More breaks than `MAX_RELOAD_ASKS`: the limit is for each of them.
    for (let adBreak = 1; adBreak <= MAX_RELOAD_ASKS + 2; adBreak++) {
        scope.events.length = 0;
        scope.twitch.mainHasAds = true;
        for (let i = 0; i < MAX_RELOAD_ASKS * 2; i++) {
            await text(scope, HEVC_MEDIA_URL);
            t.mock.timers.tick(RELOAD_RETRY_MS);
        }
        const reloads = scope.events.filter((e) => e === 'reload-player').length;
        assert.equal(reloads, MAX_RELOAD_ASKS, `break ${adBreak}`);
        scope.twitch.mainHasAds = false;
        await text(scope, HEVC_MEDIA_URL);
        assert.ok(scope.events.includes('ad-end'));
        t.mock.timers.tick(HEVC_RESTORE_MS);
    }
});

test('a reload asked during a break is not asked again once the break is over', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    const scope = fakeScope();
    const twitchFetch = scope.fetch;
    scope.fetch = (input, init) =>
        String(input).includes('sig=orig') ? Promise.resolve(new Response(HEVC_MASTER)) : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    await text(scope, HEVC_MEDIA_URL);
    // The player was not reloaded, and the ad is over: it no longer needs the H.264 variants.
    scope.twitch.mainHasAds = false;
    await text(scope, HEVC_MEDIA_URL);
    t.mock.timers.tick(RELOAD_RETRY_MS);
    await text(scope, HEVC_MEDIA_URL);
    assert.equal(scope.events.filter((e) => e === 'reload-player').length, 1);
});

test('a reload asked after a break is not asked again by the playlist that starts the next one', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.mainHasAds = false;
    await text(scope, MAIN_MEDIA_URL);
    // The backup is lost after the break, and the page does not reload the player.
    scope.twitch.backupFails = true;
    await text(scope, MAIN_MEDIA_URL);
    assert.equal(scope.events.at(-1), 'reload-player');
    scope.events.length = 0;
    scope.twitch.backupFails = false;
    scope.twitch.mainHasAds = true;
    t.mock.timers.tick(RELOAD_RETRY_MS);
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);
});

test('a reload for a lost backup is not asked again once the player is on a new backup', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.backupFails = true;
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'reload-player', 'ad-stripped']);
    // The player was not reloaded, and a backup answers again: the player moves to it.
    scope.twitch.backupFails = false;
    await text(scope, MAIN_MEDIA_URL);
    assert.equal(scope.lastEvent?.__adswap, 'ad-swapped');
    t.mock.timers.tick(RELOAD_RETRY_MS);
    await text(scope, MAIN_MEDIA_URL);
    assert.equal(scope.events.filter((e) => e === 'reload-player').length, 1);
});

test('one failed fetch of the backup during a break does not reload the player', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);
    scope.twitch.backupFailures = 1;
    await text(scope, MAIN_MEDIA_URL);
    assert.ok(!scope.events.includes('reload-player'));
    assert.equal(scope.lastEvent?.__adswap, 'ad-swapped');
});

test('a second master without HEVC variants keeps the H.264 copy of the HEVC one', async () => {
    // Just before a mid-roll Twitch opens a small picture-by-picture player whose master has only H.264 variants.
    const PBYP_USHER_URL = USHER_URL.replace('sig=orig', 'sig=pbyp');
    const PBYP_MASTER =
        '#EXTM3U\n' +
        '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,CODECS="avc1.4D401E,mp4a.40.2",VIDEO="360p30"\n' +
        'https://weaver/pbyp360.m3u8\n';
    const scope = fakeScope();
    const twitchFetch = scope.fetch;
    scope.fetch = (input, init) => {
        const url = String(input);
        if (url === PBYP_USHER_URL) return Promise.resolve(new Response(PBYP_MASTER));
        return url.includes('sig=orig') ? Promise.resolve(new Response(HEVC_MASTER)) : twitchFetch(input, init);
    };
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    await text(scope, PBYP_USHER_URL);

    // The main player is still moved to H.264, not handed an H.264 backup in its HEVC decoder.
    const stripped = await text(scope, HEVC_MEDIA_URL);
    assert.ok(!hasSegment(stripped, 'https://ad.ts') && hasSegment(stripped, 'https://live.ts'));
    assert.deepEqual(scope.events, ['ad-start', 'reload-player', 'ad-stripped']);
    assert.equal(scope.twitch.gqlBodies.length, 0);
    assert.ok(!(await text(scope, USHER_URL)).includes('hvc1'));

    // The small player, opened again, gets its own master: not the main player's, with its token and variants.
    assert.equal(await text(scope, PBYP_USHER_URL), PBYP_MASTER);
});

describe('after an ad break on an HEVC stream', () => {
    /** A 1440p player (padded URL) of the H.264 master. */
    const AVC_1440 = MAIN_MEDIA_URL + ' '.repeat(3);

    /** An HEVC player moved to the H.264 variants for an ad break that has just ended, at `Date.now()` 0. */
    async function afterBreak(overrides: Partial<FakeTwitch> = {}) {
        mock.timers.enable({ apis: ['Date'], now: 0 });
        const scope = fakeScope(overrides);
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) =>
            String(input).includes('sig=orig') ? Promise.resolve(new Response(HEVC_MASTER)) : twitchFetch(input, init);
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        await text(scope, HEVC_MEDIA_URL);
        await text(scope, USHER_URL);
        await text(scope, AVC_1440);
        scope.twitch.mainHasAds = false;
        await text(scope, AVC_1440);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
        return scope;
    }

    const reloads = (scope: { events: string[] }) => scope.events.filter((e) => e === 'reload-player').length;

    test('a 1440p player goes back to the HEVC variants once no ad came for a while', async (t) => {
        t.after(() => mock.timers.reset());
        const scope = await afterBreak();
        const before = reloads(scope);
        mock.timers.tick(HEVC_RESTORE_MS - 1);
        await text(scope, AVC_1440);
        assert.equal(reloads(scope), before);
        assert.ok(!(await text(scope, USHER_URL)).includes('hvc1'));

        mock.timers.tick(1);
        await text(scope, AVC_1440);
        assert.equal(reloads(scope), before + 1);
        assert.ok((await text(scope, USHER_URL)).includes('hvc1'));
        // Once only.
        await text(scope, HEVC_MEDIA_URL);
        assert.equal(reloads(scope), before + 1);
    });

    test('a player at 1080p or less (no padded URL) stays on the H.264 variants', async (t) => {
        t.after(() => mock.timers.reset());
        // A backup as good as the player asks: nothing to go back for.
        const scope = await afterBreak({ backupHeight: 1080 });
        const before = reloads(scope);
        mock.timers.tick(HEVC_RESTORE_MS * 10);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), before);
        assert.ok(!(await text(scope, USHER_URL)).includes('hvc1'));
    });

    test('a pre-roll right after going back doubles the wait, and after a few the channel stays on H.264', async (t) => {
        t.after(() => mock.timers.reset());
        const scope = await afterBreak();
        for (let failed = 0; failed < MAX_HEVC_RESTORES; failed++) {
            const wait = HEVC_RESTORE_MS * 2 ** failed;
            mock.timers.tick(wait - 1);
            const before = reloads(scope);
            await text(scope, AVC_1440);
            assert.equal(reloads(scope), before, `no reload before ${wait} ms`);
            mock.timers.tick(1);
            await text(scope, AVC_1440);
            assert.equal(reloads(scope), before + 1, `reload after ${wait} ms`);

            // The fresh HEVC player gets a pre-roll: back on H.264 for it.
            await text(scope, USHER_URL);
            mock.timers.tick(PRE_ROLL_WINDOW_MS - 1);
            scope.twitch.mainHasAds = true;
            await text(scope, HEVC_MEDIA_URL);
            assert.ok(!(await text(scope, USHER_URL)).includes('hvc1'));
            await text(scope, AVC_1440);
            scope.twitch.mainHasAds = false;
            await text(scope, AVC_1440);
            assert.deepEqual(scope.events.slice(-1), ['ad-end']);
        }
        const before = reloads(scope);
        mock.timers.tick(HEVC_RESTORE_MS * 2 ** (MAX_HEVC_RESTORES + 2));
        await text(scope, AVC_1440);
        assert.equal(reloads(scope), before);
    });

    test('a mid-roll long after going back does not count against it', async (t) => {
        t.after(() => mock.timers.reset());
        const scope = await afterBreak();
        mock.timers.tick(HEVC_RESTORE_MS);
        await text(scope, AVC_1440);
        await text(scope, USHER_URL);
        mock.timers.tick(PRE_ROLL_WINDOW_MS);
        scope.twitch.mainHasAds = true;
        await text(scope, HEVC_MEDIA_URL);
        await text(scope, USHER_URL);
        await text(scope, AVC_1440);
        scope.twitch.mainHasAds = false;
        await text(scope, AVC_1440);
        // Same wait as the first time.
        const before = reloads(scope);
        mock.timers.tick(HEVC_RESTORE_MS);
        await text(scope, AVC_1440);
        assert.equal(reloads(scope), before + 1);
    });
});

test('a player left on a backup gets its own playlist once it asks for an HEVC variant', async () => {
    const scope = fakeScope({ mainHasAds: false, backupHeight: 1080 });
    const twitchFetch = scope.fetch;
    scope.fetch = async (input, init) =>
        String(input) === USHER_URL ? new Response(HEVC_MASTER) : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    // At 1080p (H.264) during the break: moved to a backup, and left on it.
    scope.twitch.mainHasAds = true;
    await text(scope, MAIN_MEDIA_URL);
    const own = CLEAN_PLAYLIST.replace('clean', 'own');
    scope.twitch.mainPlaylist = own;
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    // Back up to 1440p: the backup is H.264, which an HEVC player cannot decode.
    assert.equal(await text(scope, HEVC_MEDIA_URL), own);
    // It stays on its own stream from then on, with no reload.
    assert.equal(await text(scope, MAIN_MEDIA_URL), own);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-end']);
});

test("a player on another player's playlist gets its own once it asks for an HEVC variant", async () => {
    const scope = fakeScope({ mainHasAds: false, backupHasAds: true });
    const usher = (sig: string) => USHER_URL.replace('sig=orig', `sig=${sig}`);
    const small = (name: string) =>
        `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,CODECS="avc1.4D401E",VIDEO="360p30"\nhttps://weaver/${name}.m3u8\n`;
    let smallAds = false;
    const twitchFetch = scope.fetch;
    scope.fetch = async (input, init) => {
        const url = String(input);
        if (url === USHER_URL) return new Response(HEVC_MASTER);
        if (url === usher('pbyp')) return new Response(small('pbyp360'));
        if (url === usher('other')) return new Response(small('other360'));
        if (url === 'https://weaver/pbyp360.m3u8') return new Response(CLEAN_PLAYLIST);
        if (url === 'https://weaver/other360.m3u8') return new Response(smallAds ? AD_PLAYLIST : CLEAN_PLAYLIST);
        return twitchFetch(input, init);
    };
    installWorkerHook(scope, config);
    for (const url of [USHER_URL, usher('pbyp'), usher('other')]) await text(scope, url);
    await text(scope, 'https://weaver/pbyp360.m3u8');
    scope.twitch.mainHasAds = true;
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST); // borrowed
    smallAds = true;
    await text(scope, 'https://weaver/other360.m3u8'); // keeps the break going
    const own = CLEAN_PLAYLIST.replace('clean', 'own');
    scope.twitch.mainPlaylist = own;
    assert.equal(await text(scope, HEVC_MEDIA_URL), own);
    assert.ok(!scope.events.includes('ad-end'));
    assert.equal(await text(scope, MAIN_MEDIA_URL), own);
});

describe('after an ad break on a backup of a lower quality than the player asks', () => {
    /** A 1080p player left on the 720p backup by an ad break that has just ended, at `Date.now()` 0. */
    async function afterBreak(overrides: Partial<FakeTwitch> = {}) {
        mock.timers.enable({ apis: ['Date'], now: 0 });
        const scope = await hooked(overrides);
        await text(scope, MAIN_MEDIA_URL);
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-end']);
        return scope;
    }

    const reloads = (scope: { events: string[] }) => scope.events.filter((e) => e === 'reload-player').length;

    test('the player is reloaded on the original stream once no ad came for a while', async (t) => {
        t.after(() => mock.timers.reset());
        const scope = await afterBreak();
        mock.timers.tick(HEVC_RESTORE_MS - 1);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 0);

        mock.timers.tick(1);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 1);
        // Once only, until the reload lands.
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 1);

        // The reloaded player plays the original stream.
        await text(scope, USHER_URL);
        const before = scope.twitch.requests.length;
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.ok(!scope.twitch.requests.slice(before).some((url) => url.includes('backup')));
    });

    test('that reload is not asked again once the player asks for an HEVC variant, which takes it off the backup', async (t) => {
        t.after(() => mock.timers.reset());
        mock.timers.enable({ apis: ['Date'], now: 0 });
        const scope = fakeScope();
        const twitchFetch = scope.fetch;
        scope.fetch = async (input, init) =>
            String(input) === USHER_URL ? new Response(HEVC_MASTER) : twitchFetch(input, init);
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        mock.timers.tick(HEVC_RESTORE_MS);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 1);
        // The page did not reload it.
        mock.timers.tick(RELOAD_RETRY_MS);
        await text(scope, HEVC_MEDIA_URL);
        assert.equal(reloads(scope), 1);
    });

    test('a player on a backup as good as it asks stays on it', async (t) => {
        t.after(() => mock.timers.reset());
        const scope = await afterBreak({ backupHeight: 1080 });
        mock.timers.tick(HEVC_RESTORE_MS * 10);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 0);
    });

    test('a player back up to a quality the backup has stays on it', async (t) => {
        t.after(() => mock.timers.reset());
        // Twitch's automatic quality moves the player down to 480p, then back up to 1080p, which the backup has.
        const scope = await afterBreak({ backupHeight: 1080, backupLowerHeights: [480] });
        await text(scope, 'https://weaver/main480.m3u8');
        mock.timers.tick(HEVC_RESTORE_MS * 10);
        const before = scope.twitch.requests.length;
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 0);
        assert.ok(scope.twitch.requests.slice(before).some((url) => /backup\.m3u8\?type=[^&]+$/.test(url)));
    });

    test('a pre-roll right after the reload doubles the wait', async (t) => {
        t.after(() => mock.timers.reset());
        const scope = await afterBreak();
        mock.timers.tick(HEVC_RESTORE_MS);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 1);

        // The fresh player gets a pre-roll, played on the backup again.
        await text(scope, USHER_URL);
        mock.timers.tick(PRE_ROLL_WINDOW_MS - 1);
        scope.twitch.mainHasAds = true;
        await text(scope, MAIN_MEDIA_URL);
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.events.slice(-3), ['ad-start', 'ad-swapped', 'ad-end']);

        mock.timers.tick(2 * HEVC_RESTORE_MS - 1);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 1);
        mock.timers.tick(1);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), 2);
    });

    test('a break ended by the stall watchdog counts as the last break for the wait', async (t) => {
        t.after(() => mock.timers.reset());
        const scope = await afterBreak();
        mock.timers.tick(HEVC_RESTORE_MS * 10);
        // A mid-roll, then the player goes silent until the watchdog gives the break up.
        scope.twitch.mainHasAds = true;
        await text(scope, MAIN_MEDIA_URL);
        scope.advance(STALL_TIMEOUT_MS * (MAX_STALL_RELOADS + 1));
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
        const stallReloads = reloads(scope);

        // The player comes back ad-free, still on the backup: the wait starts from the end of that break.
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), stallReloads);
        mock.timers.tick(HEVC_RESTORE_MS);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(reloads(scope), stallReloads + 1);
    });
});

describe('a pre-roll on a fresh HEVC player', () => {
    const ALL_ADS = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');

    /** An HEVC stream whose media playlists are all ads while `main.ads` is set (the pre-roll of a fresh player). */
    function hevcWithPreroll(overrides: Partial<FakeTwitch> = {}) {
        const scope = fakeScope(overrides);
        const main = { ads: true };
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) => {
            const url = String(input).trim();
            if (url.includes('sig=orig')) return Promise.resolve(new Response(HEVC_MASTER));
            if (url === HEVC_MEDIA_URL || url === MAIN_MEDIA_URL) {
                return Promise.resolve(new Response(main.ads ? ALL_ADS : CLEAN_PLAYLIST));
            }
            return twitchFetch(input, init);
        };
        installWorkerHook(scope, config);
        return Object.assign(scope, { main });
    }

    test('is played on a backup after one reload on H.264, and the break ends with no other reload', async () => {
        const scope = hevcWithPreroll();
        await text(scope, USHER_URL);
        // Nothing to strip down to: the ad is left in until the reload lands.
        assert.equal(await text(scope, HEVC_MEDIA_URL), ALL_ADS);
        assert.deepEqual(scope.events, ['ad-start', 'reload-player', 'ad-shown']);

        // The reloaded H.264 player gets the pre-roll too: the backup is spliced in.
        assert.ok(!(await text(scope, USHER_URL)).includes('hvc1'));
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        scope.main.ads = false;
        await text(scope, MAIN_MEDIA_URL);
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.events, ['ad-start', 'reload-player', 'ad-shown', 'ad-swapped', 'ad-end']);
        assert.ok(!(await text(scope, USHER_URL)).includes('hvc1'));
    });

    test('with no ad-free backup, the H.264 player plays the pre-roll whole, with no reload after it', async () => {
        const scope = hevcWithPreroll({ gqlFails: true });
        await text(scope, USHER_URL);
        await text(scope, HEVC_MEDIA_URL);
        // Pre-roll of the H.264 player, shown since no backup is ad-free.
        for (let i = 0; i < 2; i++) {
            scope.main.ads = true;
            await text(scope, USHER_URL);
            await text(scope, MAIN_MEDIA_URL);
            scope.main.ads = false;
            await text(scope, MAIN_MEDIA_URL);
        }
        // One reload for H.264, none after the breaks: the pre-rolls were played whole.
        assert.equal(scope.events.filter((e) => e === 'reload-player').length, 1);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
        assert.ok(!(await text(scope, USHER_URL)).includes('hvc1'));
    });
});

test('once a backup is spliced in, with every backup on ads its ads are stripped, not the original stream', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    t.mock.timers.tick(NEW_SESSIONS_MS);
    scope.twitch.backupHasAds = true;
    const before = scope.twitch.requests.length;
    const tokens = scope.twitch.gqlBodies.length;
    const out = await text(scope, MAIN_MEDIA_URL);
    assert.ok(!hasSegment(out, 'https://ad.ts') && hasSegment(out, 'https://live.ts'));
    // The backup playlist was used; the only new tokens are those of the new sessions, one per backup.
    assert.ok(scope.twitch.requests.slice(before).some((url) => url.endsWith('type=embed')));
    assert.equal(scope.twitch.gqlBodies.length, tokens + config.backupPlayers.length);
    scope.twitch.backupHasAds = false;
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-stripped', 'ad-swapped']);
    assert.deepEqual(scope.lastEvent, { __adswap: 'ad-swapped', channel: 'somechannel', playerType: 'embed' });
});

test('when the spliced backup gets ads of its own, the player moves to another ad-free backup', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL); // on embed
    scope.twitch.adPlayerTypes = ['embed'];
    const out = await text(scope, MAIN_MEDIA_URL);
    // Not stripped down to the last live segment (a spinner until the embed ads are over): popout is ad-free.
    assert.ok(hasSegment(out, 'https://clean.ts') && !hasSegment(out, 'https://ad.ts'));
    assert.deepEqual(scope.lastEvent, { __adswap: 'ad-swapped', channel: 'somechannel', playerType: 'popout' });
    // The player stays on popout, even once embed is ad-free again.
    scope.twitch.adPlayerTypes = [];
    const tokens = scope.twitch.gqlBodies.length;
    await text(scope, MAIN_MEDIA_URL);
    assert.equal(scope.twitch.gqlBodies.length, tokens);
    assert.ok(scope.twitch.requests.at(-1)!.endsWith('type=popout'));
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-swapped', 'ad-swapped']);
});

test('if the spliced backup is lost, the player is reloaded on the stripped original stream', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    scope.twitch.backupFails = true;
    assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'reload-player', 'ad-stripped']);
    // Back on the original stream with a fresh player: no second reload when the break ends.
    scope.twitch.mainHasAds = false;
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events.slice(-1), ['ad-end']);
});

test('a playlist left without segments by stripping keeps the last live segment', async () => {
    const allAds = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');
    const scope = fakeScope({ mainHasAds: false, gqlFails: true });
    const twitchFetch = scope.fetch;
    let mainText: string | null = null;
    scope.fetch = (input, init) =>
        mainText !== null && String(input) === MAIN_MEDIA_URL
            ? Promise.resolve(new Response(mainText))
            : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    await text(scope, MAIN_MEDIA_URL); // live segment https://clean.ts
    mainText = allAds;
    const out = await text(scope, MAIN_MEDIA_URL);
    assert.ok(!hasSegment(out, 'https://ad.ts'));
    assert.ok(out.endsWith('#EXTINF:2.000,live\nhttps://clean.ts'));
});

test('a player held on its last live segment for too long gets the ad, and the ad-free stream back once it is', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const allAds = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');
    const scope = fakeScope({ mainHasAds: false, gqlFails: true });
    const twitchFetch = scope.fetch;
    let mainText: string | null = null;
    scope.fetch = (input, init) =>
        mainText !== null && String(input) === MAIN_MEDIA_URL
            ? Promise.resolve(new Response(mainText))
            : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    await text(scope, MAIN_MEDIA_URL); // live segment https://clean.ts
    mainText = allAds;
    assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    t.mock.timers.tick(MAX_HOLD_MS - 1);
    assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.deepEqual(scope.events, ['ad-start', 'ad-stripped', 'ad-stripped']);

    // No source has been ad-free for MAX_HOLD_MS: the ad plays rather than a frozen video.
    t.mock.timers.tick(1);
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.deepEqual(scope.events.slice(3), ['ad-shown']);

    // The break ends: the page is asked to reload the player if Twitch's ad UI stays up.
    mainText = null;
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://clean.ts'));
    assert.deepEqual(scope.events.slice(4), ['ad-end', 'reload-player']);
    assert.deepEqual(scope.lastEvent, { __adswap: 'reload-player', channel: 'somechannel', ifAdUi: true });

    // The player goes on with no reload: its next refresh is still served.
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://clean.ts'));

    // Its next break, well after this one, may lead to such a reload again.
    t.mock.timers.tick(PRE_ROLL_WINDOW_MS);
    mainText = allAds;
    await text(scope, MAIN_MEDIA_URL);
    t.mock.timers.tick(MAX_HOLD_MS);
    assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    mainText = null;
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events.slice(-2), ['ad-end', 'reload-player']);
});

test('a player is held on its last live segment again for MAX_HOLD_MS after an ad-free playlist', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const allAds = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');
    const scope = fakeScope({ mainHasAds: false, gqlFails: true });
    const twitchFetch = scope.fetch;
    let mainText: string | null = null;
    scope.fetch = (input, init) =>
        mainText !== null && String(input) === MAIN_MEDIA_URL
            ? Promise.resolve(new Response(mainText))
            : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    await text(scope, MAIN_MEDIA_URL);
    mainText = allAds;
    await text(scope, MAIN_MEDIA_URL);
    t.mock.timers.tick(MAX_HOLD_MS - 1);
    mainText = null;
    await text(scope, MAIN_MEDIA_URL);
    mainText = allAds;
    t.mock.timers.tick(1);
    assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
    assert.ok(!scope.events.includes('ad-shown'));
});

test('a player is held for MAX_HOLD_MS from its last new live segment, even with old ones still in the playlist', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    // Twitch's playlist holds the last 15 segments: once an ad starts, the live ones take 28 s to leave it.
    const windowAt = (first: number) =>
        '#EXTM3U\n' +
        `#EXT-X-MEDIA-SEQUENCE:${first}\n` +
        (first > 0 ? '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n' : '') +
        Array.from({ length: 15 }, (_, i) => first + i)
            .map((n) =>
                n < 15 ? `#EXTINF:2.000,live\nhttps://live${n}.ts` : `#EXTINF:2.000,Amazon\nhttps://ad${n}.ts`,
            )
            .join('\n');
    const scope = await hooked({ gqlFails: true, mainPlaylist: windowAt(0) });
    await text(scope, MAIN_MEDIA_URL);
    const refresh = (first: number) => {
        t.mock.timers.tick(2000);
        scope.twitch.mainPlaylist = windowAt(first);
        return text(scope, MAIN_MEDIA_URL);
    };
    // Held from the first refresh with no new live segment.
    for (let first = 1; first <= MAX_HOLD_MS / 2000; first++) {
        assert.ok(!(await refresh(first)).includes('https://ad'), `ad served on refresh ${first}`);
    }
    const out = await refresh(MAX_HOLD_MS / 2000 + 1);
    // The ad comes right after the live segments the player has, with the numbers that follow theirs.
    assert.equal(out, windowAt(6));
    assert.deepEqual(scope.events.slice(-1), ['ad-shown']);

    // New live segments after the ad: the player leaves it.
    scope.twitch.mainPlaylist = windowAt(7) + '\n#EXTINF:2.000,live\nhttps://back.ts';
    const back = await text(scope, MAIN_MEDIA_URL);
    assert.ok(hasSegment(back, 'https://back.ts'));
    assert.ok(!back.includes('https://ad'));
});

test("a reloaded player whose playlist is all ads gets the ad, not the previous player's last segment", async () => {
    // The previous player's segment may be minutes old, or of another codec: Twitch's player fails on it.
    const allAds = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');
    const scope = fakeScope({ mainHasAds: false, gqlFails: true });
    const twitchFetch = scope.fetch;
    let mainText: string | null = null;
    scope.fetch = (input, init) =>
        mainText !== null && String(input) === MAIN_MEDIA_URL
            ? Promise.resolve(new Response(mainText))
            : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    await text(scope, MAIN_MEDIA_URL); // live segment https://clean.ts
    mainText = allAds;
    await text(scope, USHER_URL); // the player is reloaded
    const out = await text(scope, MAIN_MEDIA_URL);
    assert.ok(!hasSegment(out, 'https://clean.ts'));
    assert.equal(out, allAds);
});

test('a fresh player whose playlist is all ads gets the ad, not an empty playlist', async () => {
    const allAds = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');
    const scope = fakeScope({ gqlFails: true });
    const twitchFetch = scope.fetch;
    scope.fetch = (input, init) =>
        String(input) === MAIN_MEDIA_URL ? Promise.resolve(new Response(allAds)) : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    const out = await text(scope, MAIN_MEDIA_URL);
    assert.equal(out, allAds);
    assert.deepEqual(scope.events, ['ad-start', 'ad-shown']);
});

test('an ad left in again after a backup, in the same break, is told to the page again', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const scope = await hooked({ mainHasAds: false });
    await text(scope, MAIN_MEDIA_URL);
    Object.assign(scope.twitch, { mainHasAds: true, backupHasAds: true });
    const untilLeftIn = async () => {
        for (let held = 0; held <= MAX_HOLD_MS + 4000; held += 2000) {
            if (hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts')) return;
            t.mock.timers.tick(2000);
        }
        assert.fail('the ad was never left in');
    };
    await untilLeftIn();
    assert.equal(scope.events.at(-1), 'ad-shown');
    scope.twitch.backupHasAds = false;
    t.mock.timers.tick(SEARCH_RETRY_MS);
    await text(scope, MAIN_MEDIA_URL);
    assert.equal(scope.events.at(-1), 'ad-swapped');
    scope.twitch.backupHasAds = true;
    await untilLeftIn();
    assert.equal(scope.events.at(-1), 'ad-shown');
    // Once each time, not on every refresh.
    await text(scope, MAIN_MEDIA_URL);
    assert.equal(scope.events.filter((event) => event === 'ad-shown').length, 2);
});

describe('with requests that hang', () => {
    /** The playlist the player gets, and how long it waited for it, on one clock for the dates and the timers. */
    async function timedText(t: TestContext, scope: FakeScope, limit: number) {
        let out: string | undefined;
        void text(scope, MAIN_MEDIA_URL).then((playlist) => (out = playlist));
        let waited = 0;
        for (; waited <= limit; waited += 500) {
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
            if (out !== undefined) break;
            t.mock.timers.tick(500);
            scope.advance(500);
        }
        return { out, waited };
    }

    /** A scope whose requests hang, until aborted, while `hangs` says so. */
    async function hanging(hookConfig: Config = config, overrides: Partial<FakeTwitch> = {}) {
        const scope = fakeScope(overrides);
        const twitchFetch = scope.fetch;
        const control = { hangs: (_url: string): boolean => false, delays: (_url: string): number => 0 };
        scope.fetch = async (input, init) => {
            const delay = control.delays(String(input));
            if (delay > 0) await new Promise<void>((resolve) => void scope.setTimeout(resolve, delay));
            return control.hangs(String(input))
                ? new Promise((_, reject) =>
                      init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
                  )
                : twitchFetch(input, init);
        };
        installWorkerHook(scope, hookConfig);
        await text(scope, USHER_URL);
        return Object.assign(scope, { control });
    }

    test('a player waits BACKUP_WAIT_MS at most for its backup, the others and new sessions in all', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await hanging();
        await text(scope, MAIN_MEDIA_URL);
        t.mock.timers.tick(NEW_SESSIONS_MS);
        scope.twitch.backupHasAds = true;
        scope.control.hangs = (url) => url.includes('gql.twitch.tv') || url.includes('type=popout');
        const { out, waited } = await timedText(t, scope, 4 * BACKUP_WAIT_MS);
        assert.ok(out !== undefined && !hasSegment(out, 'https://ad.ts'));
        assert.ok(waited <= BACKUP_WAIT_MS, `waited ${waited} ms`);
    });

    test('so does a player shown a pre-roll whole', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await hanging(
            { ...config, prerollSwap: true },
            { mainPlaylist: ALL_ADS_PLAYLIST, backupHasAds: true },
        );
        await text(scope, MAIN_MEDIA_URL);
        t.mock.timers.tick(NEW_SESSIONS_MS);
        scope.control.hangs = (url) => url.includes('gql.twitch.tv') || url.includes('type=popout');
        const { out, waited } = await timedText(t, scope, 4 * BACKUP_WAIT_MS);
        assert.equal(out, ALL_ADS_PLAYLIST);
        assert.ok(waited <= BACKUP_WAIT_MS, `waited ${waited} ms`);
    });

    test("a new player on a pre-roll gets another backup at once when its channel's backup hangs", async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await hanging();
        await text(scope, MAIN_MEDIA_URL);
        await text(scope, USHER_URL);
        scope.twitch.mainPlaylist = ALL_ADS_PLAYLIST;
        scope.control.hangs = (url) => url.includes('type=embed');
        const { out, waited } = await timedText(t, scope, 4 * BACKUP_WAIT_MS);
        assert.equal(out, CLEAN_PLAYLIST);
        assert.ok(waited <= BACKUP_WAIT_MS, `waited ${waited} ms`);
        assert.ok(!scope.events.includes('ad-shown'));
    });

    test('new sessions are left for the next search when too little time is left for them', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await hanging();
        await text(scope, MAIN_MEDIA_URL);
        t.mock.timers.tick(NEW_SESSIONS_MS);
        scope.twitch.backupHasAds = true;
        const tokens = scope.twitch.gqlBodies.length;
        // Both kept backups answer late, one after the other: 1 s is left for new sessions.
        scope.control.delays = (url) => (url.includes('type=embed') ? 4000 : url.includes('type=popout') ? 3000 : 0);
        await timedText(t, scope, 4 * BACKUP_WAIT_MS);
        assert.equal(scope.twitch.gqlBodies.length, tokens);
        scope.control.delays = () => 0;
        t.mock.timers.tick(SEARCH_RETRY_MS);
        await text(scope, MAIN_MEDIA_URL);
        assert.ok(scope.twitch.gqlBodies.length >= tokens + config.backupPlayers.length);
    });

    test("a new player whose channel's backup hangs waits once, then gets another backup", async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await hanging();
        await text(scope, MAIN_MEDIA_URL);
        await text(scope, USHER_URL); // a new player of the channel, whose break is on the embed backup
        scope.control.hangs = (url) => url.includes('type=embed');
        const first = await timedText(t, scope, 4 * BACKUP_WAIT_MS);
        assert.ok(first.out !== undefined && first.waited <= BACKUP_WAIT_MS, `waited ${first.waited} ms`);
        const second = await timedText(t, scope, 4 * BACKUP_WAIT_MS);
        assert.equal(second.out, CLEAN_PLAYLIST);
        assert.ok(second.waited <= BACKUP_WAIT_MS, `waited ${second.waited} ms`);
    });
});

describe('when every kept backup session has ads', () => {
    /** Twitch with ads per session: `ads(n)` tells whether the `n`th session opened (from 1) has only ads. */
    async function withSessions(hookConfig: Config = config, mainPlaylist = AD_PLAYLIST) {
        const scope = fakeScope({ mainPlaylist });
        const sessions = { opened: 0, ads: (_n: number): boolean => false };
        const twitchFetch = scope.fetch;
        scope.fetch = async (input, init) => {
            const url = String(input);
            const session = /&session=(\d+)/.exec(url)?.[1];
            if (session !== undefined)
                return new Response(sessions.ads(Number(session)) ? ALL_ADS_PLAYLIST : CLEAN_PLAYLIST);
            const res = await twitchFetch(input, init);
            if (new URL(url).hostname !== 'usher.ttvnw.net' || !url.includes('sig=s')) return res;
            const n = ++sessions.opened;
            return new Response((await res.text()).replaceAll(/type=\w+/g, (type) => `${type}&session=${n}`));
        };
        installWorkerHook(scope, hookConfig);
        await text(scope, USHER_URL);
        return Object.assign(scope, { sessions });
    }
    const perSearch = config.backupPlayers.length;

    test('the player is moved to a new one that is ad-free, and stays on it', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await withSessions();
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(scope.sessions.opened, perSearch);
        t.mock.timers.tick(NEW_SESSIONS_MS);
        scope.sessions.ads = (n) => n <= perSearch;
        for (let i = 0; i < 3; i++) assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.equal(scope.sessions.opened, 2 * perSearch);
        assert.ok(!scope.events.includes('ad-stripped') && !scope.events.includes('reload-player'));
    });

    test('new ones are asked for only NEW_SESSIONS_MS after the last ones were opened', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await withSessions();
        scope.sessions.ads = () => true;
        await text(scope, MAIN_MEDIA_URL);
        for (const times of [1, 2, 3]) {
            assert.equal(scope.sessions.opened, times * perSearch);
            t.mock.timers.tick(NEW_SESSIONS_MS - 1);
            await text(scope, MAIN_MEDIA_URL);
            assert.equal(scope.sessions.opened, times * perSearch);
            t.mock.timers.tick(SEARCH_RETRY_MS);
            await text(scope, MAIN_MEDIA_URL);
        }
    });

    test('a pre-roll shown whole is left for a new one that is ad-free', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await withSessions({ ...config, prerollSwap: true }, ALL_ADS_PLAYLIST);
        scope.sessions.ads = (n) => n <= perSearch;
        assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
        t.mock.timers.tick(NEW_SESSIONS_MS);
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.equal(scope.lastEvent?.__adswap, 'ad-swapped');
    });
});

describe('picture-by-picture player during an ad break', () => {
    // During some ads Twitch shows the channel in a small second player, which loads its own master. Its playlist can
    // be ad-free, or get ads a little after the main player's, until after they are over.
    const PBYP_USHER_URL = USHER_URL.replace('sig=orig', 'sig=pbyp');
    const PBYP_MEDIA_URL = 'https://weaver/pbyp360.m3u8';
    const PBYP_MASTER =
        '#EXTM3U\n' +
        '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,FRAME-RATE=30.000,VIDEO="360p30"\n' +
        PBYP_MEDIA_URL +
        '\n';

    async function withPbyp(hookConfig = config) {
        const scope = fakeScope();
        const pbyp = { hasAds: false, hangs: false, status: 200, playlist: null as string | null, delay: 0 };
        // What the media playlist of the other players answers, once set.
        const others = { playlist: null as string | null, hangs: false };
        const twitchFetch = scope.fetch;
        scope.fetch = async (input, init) => {
            const url = String(input);
            if (url === PBYP_MEDIA_URL && pbyp.delay > 0)
                await new Promise<void>((resolve) => void scope.setTimeout(resolve, pbyp.delay));
            if (url.includes('weaver/extra') && others.hangs)
                return new Promise((_, reject) =>
                    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)),
                );
            if (url.includes('weaver/extra') && others.playlist !== null)
                return Promise.resolve(new Response(others.playlist));
            if (url === PBYP_USHER_URL) return Promise.resolve(new Response(PBYP_MASTER));
            // Other players of the channel, loaded but not (yet) fetching.
            const extra = /sig=extra(\d+)/.exec(url)?.[1];
            if (extra !== undefined)
                return Promise.resolve(
                    new Response(PBYP_MASTER.replace(PBYP_MEDIA_URL, `https://weaver/extra${extra}.m3u8`)),
                );
            if (url === PBYP_MEDIA_URL && pbyp.hangs)
                return new Promise((_, reject) =>
                    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)),
                );
            if (url === PBYP_MEDIA_URL) {
                const playlist = pbyp.playlist ?? (pbyp.hasAds ? AD_PLAYLIST : CLEAN_PLAYLIST);
                return Promise.resolve(new Response(playlist, { status: pbyp.status }));
            }
            return twitchFetch(input, init);
        };
        installWorkerHook(scope, hookConfig);
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        await text(scope, PBYP_USHER_URL);
        return Object.assign(scope, { pbyp, others });
    }

    /**
     * The main player on the small player's playlist, then a refresh on which that one answers late (as
     * `pbyp` then says) and the request for a third player's playlist is cut short by the wait for the refresh.
     */
    async function cutShortOnBorrowed(t: TestContext, answer: Partial<{ status: number; playlist: string }>) {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        await text(scope, USHER_URL.replace('sig=orig', 'sig=extra1'));
        scope.others.playlist = CLEAN_PLAYLIST;
        await text(scope, 'https://weaver/extra1.m3u8');
        scope.twitch.backupHasAds = true;
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        Object.assign(scope.pbyp, { delay: 4000, ...answer });
        scope.others.hangs = true;
        let playlist: string | undefined;
        void text(scope, MAIN_MEDIA_URL).then((out) => (playlist = out));
        for (let waited = 0; playlist === undefined && waited <= BACKUP_WAIT_MS; waited += 500) {
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
            t.mock.timers.tick(500);
            scope.advance(500);
        }
        assert.ok(playlist !== undefined, 'the main player got no playlist');
        // Then the small player answers in time, and a backup is ad-free too.
        const own = CLEAN_PLAYLIST.replace('clean.ts', 'pbyp.ts');
        Object.assign(scope.pbyp, { delay: 0, status: 200, playlist: own });
        scope.others.hangs = false;
        scope.twitch.backupHasAds = false;
        return text(scope, MAIN_MEDIA_URL);
    }

    test('a player stays on a borrowed playlist when the wait ends before every playlist was tried', async (t) => {
        const out = await cutShortOnBorrowed(t, { playlist: '#EXTM3U\n' });
        assert.ok(hasSegment(out, 'https://pbyp.ts'), out);
    });

    test('it does not stay on a borrowed playlist that answered with an error before the wait ended', async (t) => {
        const out = await cutShortOnBorrowed(t, { status: 503 });
        assert.ok(hasSegment(out, 'https://clean.ts'), out);
    });

    test('its ad-free refreshes do not end the break of the main player', async () => {
        const scope = await withPbyp();
        for (let i = 0; i < 3; i++) {
            assert.equal(await text(scope, PBYP_MEDIA_URL), CLEAN_PLAYLIST);
            assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        }
        assert.deepEqual(scope.events, [
            'ad-start',
            'ad-swapped',
            'ad-free-player',
            'ad-swapped',
            'ad-swapped',
            'ad-swapped',
        ]);
        // The break ends with the main player's own playlist.
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
    });

    test('when every backup gets ads too, the main player gets its ad-free playlist', async () => {
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.ok(!scope.events.includes('ad-stripped'));
        // The page hears of it, to hide Twitch's countdown of the ad.
        assert.deepEqual(scope.lastEvent, {
            __adswap: 'ad-swapped',
            channel: 'somechannel',
            playerType: 'another player',
        });
        // Not once it gets ads too: then the ads are stripped.
        scope.pbyp.hasAds = true;
        await text(scope, PBYP_MEDIA_URL);
        assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
        assert.equal(scope.lastEvent?.__adswap, 'ad-stripped');
    });

    test('a playlist of the small player that never comes is given up after a while, and the ads are stripped', async () => {
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        scope.pbyp.hangs = true;
        let playlist: string | undefined;
        void text(scope, MAIN_MEDIA_URL).then((answer) => (playlist = answer));
        for (let tries = 0; playlist === undefined && tries < 3; tries++) {
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
            scope.advance(BACKUP_TIMEOUT_MS);
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        }
        assert.ok(playlist !== undefined, 'the main player got no playlist');
        assert.ok(!hasSegment(playlist, 'https://ad.ts'));
        assert.ok(scope.events.includes('ad-stripped'));
        // The small player counts as gone: its playlist is not asked for again, even once it would answer.
        scope.pbyp.hangs = false;
        const swaps = scope.events.filter((event) => event === 'ad-swapped').length;
        assert.ok(!hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://ad.ts'));
        assert.equal(scope.events.filter((event) => event === 'ad-swapped').length, swaps);
    });

    test('a small player given up for no answer is used again once it fetches its playlist again', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 0 });
        const scope = await withPbyp({ ...config, debug: true });
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        scope.pbyp.hangs = true;
        let playlist: string | undefined;
        void text(scope, MAIN_MEDIA_URL).then((answer) => (playlist = answer));
        for (let tries = 0; playlist === undefined && tries < 3; tries++) {
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
            scope.advance(BACKUP_TIMEOUT_MS);
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        }
        assert.ok(playlist !== undefined, 'the main player got no playlist');
        assert.ok(
            scope.logs.some((line) => line.includes('no answer in')),
            'the error is logged',
        );
        // The small player answers again: its own fetch shows it is there, and the main player gets its playlist.
        scope.pbyp.hangs = false;
        await text(scope, PBYP_MEDIA_URL);
        t.mock.timers.tick(SEARCH_RETRY_MS);
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.equal(scope.lastEvent?.__adswap, 'ad-swapped');
    });

    test('a small player given up for an error answer is used again once it fetches its playlist again', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 0 });
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        scope.pbyp.status = 503;
        await text(scope, MAIN_MEDIA_URL);
        assert.ok(scope.events.includes('ad-stripped'));
        scope.pbyp.status = 200;
        await text(scope, PBYP_MEDIA_URL);
        t.mock.timers.tick(SEARCH_RETRY_MS);
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.equal(scope.lastEvent?.__adswap, 'ad-swapped');
    });

    test('a small player given up for an error answer still holds the break once it gets ads', async () => {
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        scope.pbyp.status = 503;
        await text(scope, MAIN_MEDIA_URL);
        scope.pbyp.status = 200;
        scope.pbyp.hasAds = true;
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        assert.ok(!scope.events.includes('ad-end'));
    });

    test('a small player given up by two requests at once is still put back', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 0 });
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        scope.pbyp.status = 503;
        await Promise.all([text(scope, MAIN_MEDIA_URL), text(scope, MAIN_MEDIA_URL)]);
        scope.pbyp.status = 200;
        await text(scope, PBYP_MEDIA_URL);
        t.mock.timers.tick(SEARCH_RETRY_MS);
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    });

    test('its playlist is not used while it has no segment', async () => {
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        scope.pbyp.playlist = '#EXTM3U\n';
        assert.ok(hasSegment(await text(scope, MAIN_MEDIA_URL), 'https://live.ts'));
        assert.equal(scope.lastEvent?.__adswap, 'ad-stripped');
    });

    test('the main player stays on that ad-free playlist after the small player is gone, until the break ends', async () => {
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        // The small player fetches nothing more: its playlist still stands in for the main player's ads.
        for (let i = 0; i < 10; i++) assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.ok(!scope.events.includes('ad-stripped'));
        scope.twitch.mainHasAds = false;
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
        assert.ok(!scope.events.includes('reload-player'));
    });

    test('the page hears when it is ad-free, and when it gets an ad of its own', async () => {
        const scope = await withPbyp();
        await text(scope, PBYP_MEDIA_URL);
        await text(scope, PBYP_MEDIA_URL);
        assert.deepEqual(scope.adFreeReports, [true]);
        scope.pbyp.hasAds = true;
        await text(scope, PBYP_MEDIA_URL);
        assert.deepEqual(scope.lastEvent, { __adswap: 'ad-free-player', channel: 'somechannel', available: false });
        scope.pbyp.hasAds = false;
        await text(scope, PBYP_MEDIA_URL);
        assert.deepEqual(scope.adFreeReports, [true, false, true]);
        // Nothing more once the break is over.
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(scope.lastEvent?.__adswap, 'ad-end');
        await text(scope, PBYP_MEDIA_URL);
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.adFreeReports, [true, false, true]);
    });

    test('when its ads are over, the main player gets its playlist without the old ads', async () => {
        const scope = await withPbyp();
        scope.pbyp.playlist = ADS_OVER_PLAYLIST;
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.backupHasAds = true;
        const out = await text(scope, MAIN_MEDIA_URL);
        assert.ok(hasSegment(out, 'https://live2.ts') && !hasSegment(out, 'https://ad.ts'));
        assert.equal(scope.lastEvent?.__adswap, 'ad-swapped');
    });

    test('on a backup in an ad, it gets its own playlist once that is ad-free, so it is ad-free as reported', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await withPbyp();
        scope.pbyp.hasAds = true;
        assert.equal(await text(scope, PBYP_MEDIA_URL), CLEAN_PLAYLIST); // moved to a backup
        scope.twitch.backupPlaylists = { embed: ALL_ADS_PLAYLIST, popout: ALL_ADS_PLAYLIST };
        await text(scope, PBYP_MEDIA_URL);
        scope.pbyp.playlist = ADS_OVER_PLAYLIST;
        for (let i = 0; i < 2; i++) {
            assert.ok(hasSegment(await text(scope, PBYP_MEDIA_URL), 'https://live2.ts'));
            t.mock.timers.tick(MAX_HOLD_MS);
        }
        assert.deepEqual(scope.adFreeReports, [true]);
        assert.ok(!scope.events.includes('ad-shown') && !scope.events.includes('reload-player'));
    });

    test('they do not keep a stalled main player from being reloaded', async () => {
        const scope = await withPbyp();
        for (let i = 0; i < 3; i++) {
            scope.advance(STALL_TIMEOUT_MS / 4);
            await text(scope, PBYP_MEDIA_URL);
        }
        scope.advance(STALL_TIMEOUT_MS / 4);
        assert.equal(scope.lastEvent?.__adswap, 'reload-player');
        assert.equal(typeof (scope.lastEvent as { stalledSince?: number }).stalledSince, 'number');
    });

    test('when it gets ads too, the break goes on until its ads are over', async () => {
        const scope = await withPbyp();
        scope.pbyp.hasAds = true;
        assert.equal(await text(scope, PBYP_MEDIA_URL), CLEAN_PLAYLIST);
        // The main player's ads are over first: it stays on the backup, with no reload that would bring the ads back.
        scope.twitch.mainHasAds = false;
        const backupRequests = scope.twitch.requests.length;
        for (let i = 0; i < 3; i++) {
            assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
            await text(scope, PBYP_MEDIA_URL);
        }
        assert.ok(scope.twitch.requests.length > backupRequests + 3);
        assert.ok(!scope.events.includes('ad-end') && !scope.events.includes('reload-player'));
        // Then the small player's.
        scope.pbyp.hasAds = false;
        await text(scope, PBYP_MEDIA_URL);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
    });

    test("when its ads outlast an ad cut short on the main player, the page is still asked to clear Twitch's ad UI", async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = await withPbyp();
        scope.pbyp.hasAds = true;
        scope.twitch.backupHasAds = true;
        await text(scope, PBYP_MEDIA_URL);
        // No source is ad-free: the main player is held, then shown the ad.
        for (let i = 0; i < 3; i++) {
            await text(scope, MAIN_MEDIA_URL);
            t.mock.timers.tick(MAX_HOLD_MS);
        }
        assert.ok(scope.events.includes('ad-shown'));
        // Its ads are over first, then the small player's, which end the break.
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        assert.ok(!scope.events.includes('ad-end'));
        scope.pbyp.hasAds = false;
        await text(scope, PBYP_MEDIA_URL);
        assert.deepEqual(scope.events.slice(-2), ['ad-end', 'reload-player']);
        assert.deepEqual(scope.lastEvent, { __adswap: 'reload-player', channel: 'somechannel', ifAdUi: true });
    });

    test('when its ads are over, the break goes on for a main player that was asked to reload but was not', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        const scope = fakeScope();
        const pbyp = { hasAds: true };
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) => {
            const url = String(input);
            if (url === USHER_URL) return Promise.resolve(new Response(HEVC_MASTER));
            if (url === PBYP_USHER_URL) return Promise.resolve(new Response(PBYP_MASTER));
            if (url === PBYP_MEDIA_URL)
                return Promise.resolve(new Response(pbyp.hasAds ? AD_PLAYLIST : CLEAN_PLAYLIST));
            return twitchFetch(input, init);
        };
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        await text(scope, PBYP_USHER_URL);
        // The HEVC player is asked to reload each time, and goes on with its ads.
        for (let i = 0; i <= MAX_RELOAD_ASKS; i++) {
            await text(scope, HEVC_MEDIA_URL);
            await text(scope, PBYP_MEDIA_URL);
            t.mock.timers.tick(RELOAD_RETRY_MS);
            await text(scope, HEVC_MEDIA_URL);
            pbyp.hasAds = false;
            await text(scope, PBYP_MEDIA_URL);
            assert.ok(!scope.events.includes('ad-end'), `after ${i + 1} waits`);
            pbyp.hasAds = true;
        }
        assert.equal(scope.events.filter((e) => e === 'reload-player').length, MAX_RELOAD_ASKS);
        scope.twitch.mainHasAds = false;
        pbyp.hasAds = false;
        await text(scope, PBYP_MEDIA_URL);
        await text(scope, HEVC_MEDIA_URL);
        assert.equal(scope.events.filter((e) => e === 'ad-end').length, 1);
    });

    test('it is kept while it plays its ads, however many players load after it', async () => {
        const scope = await withPbyp();
        scope.pbyp.hasAds = true;
        await text(scope, PBYP_MEDIA_URL);
        for (let i = 0; i <= MAX_MASTERS; i++) await text(scope, USHER_URL.replace('sig=orig', `sig=extra${i}`));
        // The main player's ads are over first: the break goes on until the small player's are.
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        assert.ok(!scope.events.includes('ad-end'));
        scope.pbyp.hasAds = false;
        await text(scope, PBYP_MEDIA_URL);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
    });

    test('when it goes away during its ads, the break ends', async () => {
        const scope = await withPbyp();
        scope.pbyp.hasAds = true;
        await text(scope, PBYP_MEDIA_URL);
        scope.twitch.mainHasAds = false;
        for (let i = 1; i < BYSTANDER_REFRESHES; i++) await text(scope, MAIN_MEDIA_URL);
        assert.ok(!scope.events.includes('ad-end'));
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
    });

    test('once the player with the ads is gone, they end the break', async () => {
        const scope = await withPbyp();
        for (let i = 1; i < BYSTANDER_REFRESHES; i++) await text(scope, PBYP_MEDIA_URL);
        assert.ok(!scope.events.includes('ad-end'));
        await text(scope, PBYP_MEDIA_URL);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
    });
});

describe('stall watchdog', () => {
    test('a player that stops fetching playlists during an ad break is reloaded, a few times at most', async () => {
        const scope = await hooked();
        await text(scope, MAIN_MEDIA_URL);
        scope.advance(STALL_TIMEOUT_MS - 1);
        assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);
        scope.advance(1);
        assert.equal(scope.lastEvent?.__adswap, 'reload-player');
        assert.equal(typeof (scope.lastEvent as { stalledSince?: number }).stalledSince, 'number');
        scope.advance(STALL_TIMEOUT_MS * 10);
        assert.equal(scope.events.filter((e) => e === 'reload-player').length, MAX_STALL_RELOADS);
    });

    test('a player still silent after every reload (the stream ended) ends the break, so the banner goes', async () => {
        const scope = await hooked();
        await text(scope, MAIN_MEDIA_URL);
        scope.advance(STALL_TIMEOUT_MS * MAX_STALL_RELOADS);
        assert.ok(!scope.events.includes('ad-end'));
        scope.advance(STALL_TIMEOUT_MS);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
        scope.advance(STALL_TIMEOUT_MS * 10);
        assert.deepEqual(scope.events.slice(-1), ['ad-end']);
    });

    test('a refresh resets it, and it stops with the ad break', async () => {
        const scope = await hooked();
        await text(scope, MAIN_MEDIA_URL);
        scope.advance(STALL_TIMEOUT_MS - 1);
        await text(scope, MAIN_MEDIA_URL);
        scope.advance(STALL_TIMEOUT_MS - 1);
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        const reloads = scope.events.filter((e) => e === 'reload-player').length;
        scope.advance(STALL_TIMEOUT_MS * 10);
        assert.equal(scope.events.filter((e) => e === 'reload-player').length, reloads);
        assert.ok(scope.events.every((e, i) => e !== 'reload-player' || scope.events[i - 1] === 'ad-end'));
    });

    test('it does not reload a player that waits on a slow search for an ad-free source', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 0 });
        const scope = fakeScope({ backupHasAds: true });
        let hangs = false;
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) =>
            hangs && !String(input).includes('main')
                ? new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
                : twitchFetch(input, init);
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        scope.advance(SEARCH_RETRY_MS);
        t.mock.timers.tick(SEARCH_RETRY_MS);
        // Every backup request now hangs until it is given up: the search outlasts the watchdog.
        hangs = true;
        const settled = async () => {
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        };
        let playlist: string | undefined;
        void text(scope, MAIN_MEDIA_URL).then((answer) => (playlist = answer));
        for (let ms = 0; playlist === undefined && ms < BACKUP_TIMEOUT_MS * 10; ms += 1000) {
            await settled();
            scope.advance(1000);
        }
        await settled();
        assert.ok(playlist !== undefined, 'the player got no playlist');
        assert.ok(!scope.events.includes('reload-player'));
        // Silent from then on: it is reloaded.
        scope.advance(STALL_TIMEOUT_MS);
        assert.equal(scope.lastEvent?.__adswap, 'reload-player');
    });

    describe('once it asked for a reload', () => {
        const usherUrl = (type: string) => USHER_URL.replace('token=orig', `token={"player_type":"${type}"}`);
        const NEW_MEDIA_URL = 'https://weaver/new.m3u8';

        /** A break whose stalled player was reloaded: a player of type `type` then loads the channel. */
        async function reloadedAs(type: string) {
            const scope = fakeScope();
            const twitchFetch = scope.fetch;
            let loads = 0;
            scope.fetch = async (input, init) => {
                const url = String(input);
                if (url.includes('player_type') && loads++ > 0)
                    return new Response(MASTER.replace(MAIN_MEDIA_URL, NEW_MEDIA_URL));
                return url === NEW_MEDIA_URL ? new Response(CLEAN_PLAYLIST) : twitchFetch(input, init);
            };
            installWorkerHook(scope, config);
            await text(scope, usherUrl('site'));
            await text(scope, MAIN_MEDIA_URL);
            scope.advance(STALL_TIMEOUT_MS);
            assert.equal(scope.lastEvent?.__adswap, 'reload-player');
            scope.events.length = 0;
            await text(scope, usherUrl(type));
            return scope;
        }

        test('the refreshes of the new player reset it, though it has no ad', async () => {
            const scope = await reloadedAs('site');
            for (let i = 1; i < BYSTANDER_REFRESHES; i++) {
                scope.advance(2000);
                await text(scope, NEW_MEDIA_URL);
            }
            assert.deepEqual(scope.events, []);
            // It stalls too: it is reloaded.
            scope.advance(STALL_TIMEOUT_MS);
            assert.deepEqual(scope.events, ['reload-player']);
        });

        test('a new player that stops too, each time, is reloaded a few times at most', async () => {
            const scope = await reloadedAs('site');
            for (let i = 0; i < MAX_STALL_RELOADS * 2; i++) {
                await text(scope, usherUrl('site'));
                await text(scope, NEW_MEDIA_URL);
                scope.advance(STALL_TIMEOUT_MS);
            }
            // The first one was asked before.
            assert.equal(scope.events.filter((e) => e === 'reload-player').length, MAX_STALL_RELOADS - 1);
            assert.ok(scope.events.includes('ad-end'));
        });

        test('those of the small picture-by-picture player do not', async () => {
            const scope = await reloadedAs('picture-by-picture');
            for (let i = 1; i < BYSTANDER_REFRESHES; i++) {
                scope.advance(2000);
                await text(scope, NEW_MEDIA_URL);
            }
            assert.ok(scope.events.includes('reload-player'));
        });
    });

    test('it stops when the player moves to another channel', async () => {
        const scope = await hooked();
        await text(scope, MAIN_MEDIA_URL);
        await text(scope, USHER_URL.replace('somechannel', 'otherchannel'));
        scope.advance(STALL_TIMEOUT_MS * 10);
        assert.ok(!scope.events.includes('reload-player'));
    });
});

test('moving to another channel during an ad break ends it, without reloading the player', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    await text(scope, USHER_URL.replace('somechannel', 'otherchannel'));
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-end']);
    assert.deepEqual(scope.lastEvent, { __adswap: 'ad-end', channel: 'somechannel' });
    // Back on the first channel, now ad-free: no stale break, so no reload.
    scope.twitch.mainHasAds = false;
    await text(scope, USHER_URL);
    await text(scope, MAIN_MEDIA_URL);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped', 'ad-end']);
});

test('a backup found after the move to another channel brings no notice back', async () => {
    const scope = await hooked();
    let answered = false;
    const late = text(scope, MAIN_MEDIA_URL).then((body) => ((answered = true), body));
    while (!scope.events.includes('ad-start')) await Promise.resolve();
    // The player moves away while the backups are asked for.
    await text(scope, USHER_URL.replace('somechannel', 'otherchannel'));
    assert.equal(answered, false, 'the player moves away before the backups answer');
    assert.equal(await late, CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, ['ad-start', 'ad-end']);
});

test('a backup found after the move to another channel is not used for the next pre-roll', async () => {
    const scope = await hooked();
    const late = text(scope, MAIN_MEDIA_URL);
    while (!scope.events.includes('ad-start')) await Promise.resolve();
    await text(scope, USHER_URL.replace('somechannel', 'otherchannel'));
    await late;

    // Back on the first channel, on a pre-roll, with ads on every backup: the new player gets its own ad.
    scope.twitch.mainPlaylist = ALL_ADS_PLAYLIST;
    const backupAd = ALL_ADS_PLAYLIST.replaceAll('https://ad.ts', 'https://backup-ad.ts');
    scope.twitch.backupPlaylists = { embed: backupAd, popout: backupAd };
    await text(scope, USHER_URL);
    for (let i = 0; i < 2; i++) assert.equal(await text(scope, MAIN_MEDIA_URL), ALL_ADS_PLAYLIST);
});

describe('a playlist asked for before the player moves to another channel, and answered after', () => {
    /** Holds back the answers of the main media playlist once `held` is set. */
    async function withLateAnswers() {
        const scope = fakeScope();
        const late: { held: Promise<void> | null } = { held: null };
        const twitchFetch = scope.fetch;
        scope.fetch = async (input, init) => {
            const res = await twitchFetch(input, init);
            if (String(input) === MAIN_MEDIA_URL) await late.held;
            return res;
        };
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        /** The playlist asked for just before the move. */
        const lateAnswer = async () => {
            let release = () => {};
            late.held = new Promise((resolve) => (release = resolve));
            const answer = text(scope, MAIN_MEDIA_URL);
            await text(scope, USHER_URL.replace('somechannel', 'otherchannel'));
            release();
            late.held = null;
            return answer;
        };
        return { scope, lateAnswer };
    }

    test('starts no ad break: its ads are only stripped', async () => {
        const { scope, lateAnswer } = await withLateAnswers();
        assert.ok(!hasSegment(await lateAnswer(), 'https://ad.ts'));
        scope.advance(STALL_TIMEOUT_MS * 10);
        assert.deepEqual(scope.events, []);
        // The other master was only loaded ahead: the player goes on with this channel, and its ads are blocked.
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);
    });

    test('leaves a player on the backup it is on', async () => {
        const { scope, lateAnswer } = await withLateAnswers();
        await text(scope, MAIN_MEDIA_URL);
        scope.twitch.mainHasAds = false;
        await text(scope, MAIN_MEDIA_URL);
        scope.events.length = 0;
        scope.twitch.mainHasAds = true;
        assert.equal(await lateAnswer(), CLEAN_PLAYLIST);
        assert.deepEqual(scope.events, []);
    });
});

test('backup tokens are reused within an ad break', async () => {
    const scope = await hooked();
    await text(scope, MAIN_MEDIA_URL);
    const tokens = scope.twitch.gqlBodies.length;
    await text(scope, MAIN_MEDIA_URL);
    assert.equal(scope.twitch.gqlBodies.length, tokens);
});

test('backup tokens are asked for without the session headers the page knows', async () => {
    const scope = await hooked();
    const swallowed = scope.receive({
        __adswap: 'headers',
        headers: { 'Client-Integrity': 'integrity', 'X-Device-Id': 'device', Authorization: 'OAuth secret' },
    });
    assert.equal(swallowed, true);
    await text(scope, MAIN_MEDIA_URL);
    assert.ok(scope.twitch.gqlHeaders.length > 0);
    for (const sent of scope.twitch.gqlHeaders) {
        assert.equal(sent.get('Client-Integrity'), null);
        assert.equal(sent.get('X-Device-Id'), null);
        assert.equal(sent.get('Authorization'), null);
    }
});

test('a backup token refused without the session headers is asked for again with them, without Authorization by default', async () => {
    const scope = await hooked();
    scope.twitch.gqlNeedsIntegrity = true;
    scope.receive({
        __adswap: 'headers',
        headers: { 'Client-Integrity': 'integrity', 'X-Device-Id': 'device', Authorization: 'OAuth secret' },
    });
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);
    const sent = scope.twitch.gqlHeaders;
    assert.equal(sent[0]!.get('Client-Integrity'), null);
    const retried = sent.find((headers) => headers.has('Client-Integrity'));
    assert.equal(retried?.get('Client-Integrity'), 'integrity');
    assert.equal(retried?.get('X-Device-Id'), 'device');
    assert.equal(retried?.get('Authorization'), null);
});

test('Authorization goes with the session headers when sendAuthorization is on', async () => {
    const scope = fakeScope({ gqlNeedsIntegrity: true });
    installWorkerHook(scope, { ...config, sendAuthorization: true });
    await text(scope, USHER_URL);
    scope.receive({ __adswap: 'headers', headers: { 'Client-Integrity': 'integrity', Authorization: 'OAuth secret' } });
    await text(scope, MAIN_MEDIA_URL);
    const sent = scope.twitch.gqlHeaders;
    assert.equal(sent[0]!.get('Authorization'), null);
    assert.equal(sent.find((headers) => headers.has('Client-Integrity'))?.get('Authorization'), 'OAuth secret');
});

test('a refused backup token is asked for once more, on a made-up device, when the page knows no session headers', async () => {
    const scope = await hooked();
    scope.twitch.gqlNeedsIntegrity = true;
    await text(scope, MAIN_MEDIA_URL);
    const tokenAsks = scope.twitch.gqlBodies.map((body) => body.variables.playerType);
    for (const playerType of new Set(tokenAsks)) {
        assert.equal(tokenAsks.filter((asked) => asked === playerType).length, 2);
    }
});

test('a backup token refused without a device is asked for as a signed-out viewer on a made-up device', async () => {
    const scope = await hooked();
    scope.twitch.gqlNeedsDevice = true;
    scope.receive({
        __adswap: 'headers',
        headers: { 'Client-Integrity': 'integrity', 'X-Device-Id': 'device', Authorization: 'OAuth secret' },
    });
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);
    const sent = scope.twitch.gqlHeaders;
    assert.equal(sent[0]!.get('X-Device-Id'), null);
    const devices = sent.flatMap((headers) => headers.get('X-Device-Id') ?? []);
    assert.ok(devices.length > 0);
    // One made-up device for the worker, not the viewer's, and never with the session or the login.
    assert.equal(new Set(devices).size, 1);
    assert.match(devices[0]!, /^[A-Za-z0-9]{32}$/);
    assert.notEqual(devices[0], 'device');
    for (const headers of sent) {
        assert.equal(headers.get('Client-Integrity'), null);
        assert.equal(headers.get('Authorization'), null);
    }
});

describe('the debug log says why a backup was refused', () => {
    /** The lines about `embed`, from its name on, when GQL answers each of its requests with `answer`. */
    async function refusals(t: TestContext, answer: () => Response | Promise<Response>) {
        t.mock.method(console, 'log', () => {});
        const scope = fakeScope();
        const twitchFetch = scope.fetch;
        scope.fetch = async (input, init) =>
            String(input).startsWith('https://gql.twitch.tv/') ? answer() : twitchFetch(input, init);
        installWorkerHook(scope, { ...config, debug: true });
        scope.receive({ __adswap: 'headers', headers: { 'Client-Integrity': 'integrity' } });
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        // The bug report form leaves out the lines with these words: the reason must not be in one of them.
        const reported = scope.logs.filter((line) => !/token|http/i.test(line));
        return reported.flatMap((line) => /access refused: (embed .*)/.exec(line)?.[1] ?? []).slice(0, 3);
    }

    for (const [name, answer, reason] of [
        ['an error status', () => new Response('', { status: 429 }), 'status 429'],
        [
            'GQL errors',
            () => Response.json({ errors: [{ message: 'failed integrity check' }, { message: 'other' }] }),
            'failed integrity check, other',
        ],
        ['an empty answer', () => Response.json({ data: { streamPlaybackAccessToken: null } }), 'empty answer'],
        ['JSON null', () => new Response('null'), 'empty answer'],
        ['a page that is not JSON', () => new Response('<html>'), 'not JSON'],
        ['a network error', () => Promise.reject(new TypeError('Failed to fetch')), 'TypeError: Failed to fetch'],
    ] as const) {
        test(name, async (t) => {
            assert.deepEqual(await refusals(t, answer), [
                `embed (none) ${reason}`,
                `embed (device) ${reason}`,
                `embed (session) ${reason}`,
            ]);
        });
    }
});

for (const [failure, answer] of [
    ['fails', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['answers with something that is not JSON', () => Promise.resolve(new Response('<html>'))],
] as const) {
    test(`a backup token request that ${failure} is asked for once more, on a made-up device`, async () => {
        const scope = fakeScope();
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) => {
            const deviceless = !new Headers(init?.headers).has('X-Device-Id');
            return String(input).startsWith('https://gql.twitch.tv/') && deviceless
                ? answer()
                : twitchFetch(input, init);
        };
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.deepEqual(scope.events, ['ad-start', 'ad-swapped']);
        assert.ok(scope.twitch.gqlHeaders.some((headers) => headers.has('X-Device-Id')));
    });
}

for (const [stage, hangs] of [
    [
        'token',
        (url: string, init?: RequestInit) =>
            url.startsWith('https://gql.twitch.tv/') && init?.body?.toString().includes('"embed"'),
    ],
    ['master playlist', (url: string) => url.includes('sig=s') && url.includes('token=v-embed')],
    ['media playlist', (url: string) => url.includes('backup.m3u8?type=embed')],
] as const) {
    test(`a backup whose ${stage} never comes is given up after a while, and the next backup is used`, async () => {
        const scope = fakeScope();
        const twitchFetch = scope.fetch;
        const aborted: string[] = [];
        scope.fetch = (input, init) => {
            const url = String(input);
            if (!hangs(url, init)) return twitchFetch(input, init);
            return new Promise((_, reject) =>
                init?.signal?.addEventListener('abort', () => {
                    aborted.push(url);
                    reject(init.signal!.reason);
                }),
            );
        };
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        let playlist: string | undefined;
        void text(scope, MAIN_MEDIA_URL).then((answer) => (playlist = answer));
        // A token is asked for twice (without and with a device) before the backup is given up.
        for (let tries = 0; playlist === undefined && tries < 3; tries++) {
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
            assert.equal(playlist, undefined);
            scope.advance(BACKUP_TIMEOUT_MS);
            for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        }
        assert.equal(playlist, CLEAN_PLAYLIST);
        assert.deepEqual(scope.lastEvent, { __adswap: 'ad-swapped', channel: 'somechannel', playerType: 'popout' });
        assert.equal(aborted.length, stage === 'token' ? 2 : 1);
    });
}

/** A scope whose requests matched by `hangs` never answer, until they are aborted. */
async function hangingScope(hangs: (url: string, init?: RequestInit) => boolean) {
    const scope = fakeScope();
    const twitchFetch = scope.fetch;
    scope.fetch = (input, init) =>
        hangs(String(input), init)
            ? new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
            : twitchFetch(input, init);
    installWorkerHook(scope, config);
    await text(scope, USHER_URL);
    return scope;
}

/** Asks for the main playlist and moves the clock second by second, up to `ms`: the answer, if one came by then. */
async function answerWithin(scope: FakeScope, ms: number): Promise<string | undefined> {
    const settled = async () => {
        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    };
    let playlist: string | undefined;
    void text(scope, MAIN_MEDIA_URL).then((answer) => (playlist = answer));
    await settled();
    for (let waited = 0; playlist === undefined && waited < ms; waited += 1000) {
        scope.advance(1000);
        await settled();
    }
    return playlist;
}

for (const [when, mainHasAds] of [
    ['during a break', true],
    ['after a break', false],
] as const) {
    test(`a player on a backup that stops answering ${when} waits BACKUP_WAIT_MS at most, then is reloaded`, async () => {
        let hangs = false;
        const scope = await hangingScope((url) => hangs && !url.includes('main'));
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(scope.lastEvent?.__adswap, 'ad-swapped');
        scope.twitch.mainHasAds = mainHasAds;
        await text(scope, MAIN_MEDIA_URL);
        // The media playlist, then each new token: every request of the backup hangs.
        hangs = true;
        assert.notEqual(await answerWithin(scope, BACKUP_WAIT_MS), undefined, 'the player got no playlist in time');
        assert.ok(scope.events.includes('reload-player'));
    });
}

test('a backup slow to be given up does not hold back another one that is ad-free', async () => {
    // Each token of the first backup hangs: it takes longer than BACKUP_WAIT_MS to give it up.
    const scope = await hangingScope((_url, init) => String(init?.body).includes('"playerType":"embed"'));
    assert.equal(await answerWithin(scope, BACKUP_WAIT_MS), CLEAN_PLAYLIST);
    assert.deepEqual(scope.lastEvent, { __adswap: 'ad-swapped', channel: 'somechannel', playerType: 'popout' });
});

test("Twitch's own messages are not swallowed", async () => {
    const scope = await hooked();
    assert.equal(scope.receive({ type: 'twitch' }), false);
});

test('non-Twitch requests go to the original fetch', async () => {
    const scope = await hooked();
    const res = await scope.fetch('https://example.com/x');
    assert.equal(res.status, 404);
    assert.equal(scope.twitch.requests.at(-1), 'https://example.com/x');
});

for (const [what, broken] of [
    ['answers with an error', async () => new Response('', { status: 503 })],
    ['cannot be reached', async () => Promise.reject(new TypeError('network error'))],
] as const) {
    test(`if the backup stream ${what}, ad segments are stripped`, async (t) => {
        mock.timers.enable({ apis: ['Date'], now: 0 });
        t.after(() => mock.timers.reset());
        const scope = fakeScope();
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) => (String(input).includes('backup.m3u8') ? broken() : twitchFetch(input, init));
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);

        assert.notEqual(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.deepEqual(scope.events, ['ad-start', 'ad-stripped']);

        // The broken backups are dropped from the cache, so the next search asks for new tokens: not on the very next
        // refresh, but once SEARCH_RETRY_MS has gone by.
        const tokens = scope.twitch.gqlBodies.length;
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(scope.twitch.gqlBodies.length, tokens);
        mock.timers.tick(SEARCH_RETRY_MS);
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(scope.twitch.gqlBodies.length, 2 * tokens);
    });
}

describe('a player reloaded after an ad, met by a pre-roll with no ad-free source', () => {
    const OLD_MEDIA_URL = 'https://weaver/old1080.m3u8';
    const PBYP_MEDIA_URL = 'https://weaver/pbyp360.m3u8';
    const usher = (id: string, playerType: string) =>
        USHER_URL.replace(
            'sig=orig&token=orig',
            `sig=${id}&token=${encodeURIComponent(JSON.stringify({ player_type: playerType }))}`,
        );

    /** The old player's ads are over, but still in its playlist; a new one has loaded and gets only ads. */
    async function reloaded() {
        const scope = fakeScope({ backupHasAds: true, mainPlaylist: ALL_ADS_PLAYLIST });
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) => {
            const url = String(input);
            const own = (mediaUrl: string) =>
                Promise.resolve(new Response(MASTER.replaceAll('https://weaver/main1080.m3u8', mediaUrl)));
            if (url.includes('sig=old')) return own(OLD_MEDIA_URL);
            if (url.includes('sig=pbyp')) return own(PBYP_MEDIA_URL);
            if (url === OLD_MEDIA_URL) return Promise.resolve(new Response(ADS_OVER_PLAYLIST));
            if (url === PBYP_MEDIA_URL) return Promise.resolve(new Response(ALL_ADS_PLAYLIST));
            return twitchFetch(input, init);
        };
        installWorkerHook(scope, config);
        await text(scope, usher('old', 'site'));
        await text(scope, OLD_MEDIA_URL);
        await text(scope, usher('new', 'site'));
        return scope;
    }

    test("gets the old player's playlist, live again, instead of the pre-roll", async () => {
        const scope = await reloaded();
        const out = await text(scope, MAIN_MEDIA_URL);
        assert.ok(hasSegment(out, 'https://live2.ts') && !hasSegment(out, 'https://ad.ts'));
        assert.ok(scope.events.includes('ad-swapped') && !scope.events.includes('ad-shown'));
    });

    test('does not have the old player pass for an ad-free small player, which gets ads too', async () => {
        const scope = await reloaded();
        await text(scope, MAIN_MEDIA_URL);
        await text(scope, usher('pbyp', 'picture-by-picture'));
        await text(scope, PBYP_MEDIA_URL);
        assert.deepEqual(scope.adFreeReports, []);
    });
});

describe('a player shown a pre-roll with no ad-free source', () => {
    // Its playlist is all ads from the start: the ad is left in whole, as with no blocker, and Twitch's ad UI closes by
    // itself once it is over. Cutting it short leaves that UI up, and the reload that clears it brings a new pre-roll.
    const ALL_ADS = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');

    function withAds(overrides: Partial<FakeTwitch> = { gqlFails: true }, hookConfig: Config = config) {
        const scope = fakeScope(overrides);
        const main = { text: ALL_ADS };
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) =>
            String(input) === MAIN_MEDIA_URL ? Promise.resolve(new Response(main.text)) : twitchFetch(input, init);
        installWorkerHook(scope, hookConfig);
        return Object.assign(scope, { main });
    }

    test('gets the ad unchanged to its end, even once live segments follow it', async () => {
        const scope = withAds();
        await text(scope, USHER_URL);
        assert.equal(await text(scope, MAIN_MEDIA_URL), ALL_ADS);
        scope.main.text = AD_PLAYLIST;
        assert.equal(await text(scope, MAIN_MEDIA_URL), AD_PLAYLIST);
        assert.deepEqual(scope.events, ['ad-start', 'ad-shown']);
    });

    test('has the break end on the live marker, with the playlist unchanged and no reload', async () => {
        const scope = withAds();
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        scope.main.text = ADS_OVER_PLAYLIST;
        assert.equal(await text(scope, MAIN_MEDIA_URL), ADS_OVER_PLAYLIST);
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.events, ['ad-start', 'ad-shown', 'ad-end']);
    });

    test('is not reloaded once the break is over', async () => {
        const scope = withAds();
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        scope.main.text = CLEAN_PLAYLIST;
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.events, ['ad-start', 'ad-shown', 'ad-end']);
    });

    test('with debug logs on, has the backups checked every PROBE_MS, for the log only', async (t) => {
        mock.timers.enable({ apis: ['Date'], now: 0 });
        t.after(() => mock.timers.reset());
        mock.method(console, 'log', () => {});
        const scope = withAds({ backupHasAds: true }, { ...config, debug: true });
        await text(scope, USHER_URL);
        const settled = () => new Promise((resolve) => setImmediate(resolve));
        const probe = async (ms: number) => {
            mock.timers.tick(ms);
            assert.equal(await text(scope, MAIN_MEDIA_URL), ALL_ADS);
            await settled();
        };
        assert.equal(await text(scope, MAIN_MEDIA_URL), ALL_ADS);
        const asked = scope.twitch.requests.length;

        await probe(PROBE_MS - 1);
        assert.equal(scope.twitch.requests.length, asked);
        await probe(1);
        assert.ok(scope.logs.at(-1)?.endsWith('probe, 10 s into the break: every backup still has ads'));

        scope.twitch.backupHasAds = false;
        await probe(PROBE_MS);
        assert.match(scope.logs.at(-1)!, /probe, 20 s into the break: backup \S+ 720p is ad-free, not used/);
        assert.deepEqual(scope.events, ['ad-start', 'ad-shown']);
    });

    test('with prerollSwap, is moved to a backup as soon as one is ad-free, and stays on it', async (t) => {
        mock.timers.enable({ apis: ['Date'], now: 0 });
        t.after(() => mock.timers.reset());
        const scope = withAds({ backupHasAds: true }, { ...config, prerollSwap: true });
        await text(scope, USHER_URL);
        assert.equal(await text(scope, MAIN_MEDIA_URL), ALL_ADS);

        mock.timers.tick(PROBE_MS);
        assert.equal(await text(scope, MAIN_MEDIA_URL), ALL_ADS);
        scope.twitch.backupHasAds = false;
        mock.timers.tick(PROBE_MS - 1);
        assert.equal(await text(scope, MAIN_MEDIA_URL), ALL_ADS);
        mock.timers.tick(1);
        assert.notEqual(await text(scope, MAIN_MEDIA_URL), ALL_ADS);
        assert.deepEqual(scope.events, ['ad-start', 'ad-shown', 'ad-swapped']);
        assert.deepEqual(scope.lastEvent, {
            __adswap: 'ad-swapped',
            channel: 'somechannel',
            playerType: 'embed',
            preroll: true,
        });

        // On the backup until the break is over, with no reload after it.
        assert.notEqual(await text(scope, MAIN_MEDIA_URL), ALL_ADS);
        assert.deepEqual(scope.lastEvent, { __adswap: 'ad-swapped', channel: 'somechannel', playerType: 'embed' });
        scope.main.text = CLEAN_PLAYLIST;
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(scope.events.at(-1), 'ad-end');
        assert.ok(!scope.events.includes('reload-player'));
    });

    test('has no backup checked while it plays it, with debug logs off', async () => {
        const scope = withAds({ backupHasAds: true });
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        const asked = scope.twitch.requests.length;
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(scope.twitch.requests.length, asked);
    });

    test('has the ads of a later break stripped again', async () => {
        const scope = withAds();
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        scope.main.text = CLEAN_PLAYLIST;
        await text(scope, MAIN_MEDIA_URL);
        scope.main.text = AD_PLAYLIST;
        const out = await text(scope, MAIN_MEDIA_URL);
        assert.ok(!hasSegment(out, 'https://ad.ts'));
        assert.deepEqual(scope.events.slice(3), ['ad-start', 'ad-stripped']);
    });
});

describe('playlist capture', () => {
    test('with capture on, sends the main playlists of a break to the page, as Twitch served them', async () => {
        const scope = fakeScope({ mainHasAds: false });
        installWorkerHook(scope, { ...config, capture: true });
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        scope.twitch.mainHasAds = true;
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(
            scope.captures.map((p) => [p.channel, p.url, p.ads, p.text]),
            [
                ['somechannel', MAIN_MEDIA_URL, false, CLEAN_PLAYLIST],
                ['somechannel', MAIN_MEDIA_URL, true, AD_PLAYLIST],
            ],
        );
        assert.ok(!scope.events.includes('capture' as never));
    });

    test('sends nothing with capture off', async () => {
        const scope = await hooked();
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.captures, []);
    });
});

describe('unknown DATERANGE classes', () => {
    const playlist = AD_PLAYLIST.replace('#EXTM3U\n', '#EXTM3U\n#EXT-X-DATERANGE:ID="x",CLASS="twitch-new-thing"\n');

    test('are logged once each, with debug logs on', async (t) => {
        t.mock.method(console, 'log', () => {});
        const scope = fakeScope({ mainPlaylist: playlist });
        installWorkerHook(scope, { ...config, debug: true });
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        await text(scope, MAIN_MEDIA_URL);
        const lines = scope.logs.filter((line) => line.includes('unknown DATERANGE class'));
        assert.equal(lines.length, 1);
        assert.ok(lines[0]!.endsWith('player #1: unknown DATERANGE class twitch-new-thing'));
    });

    test('are not looked for with debug logs off', async () => {
        const scope = await hooked({ mainPlaylist: playlist });
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(scope.logs, []);
    });
});

describe('a side-by-side ad range', () => {
    const range = '#EXT-X-DATERANGE:ID="m",CLASS="twitch-maf-ad",START-DATE="x",X-TV-TWITCH-AD-POD-LENGTH="1"';
    const playlist = CLEAN_PLAYLIST.replace('#EXTM3U\n', `#EXTM3U\n${range}\n`);

    test('is removed from the served playlist, starts no ad break, and is still captured', async () => {
        const scope = fakeScope({ mainPlaylist: playlist });
        installWorkerHook(scope, { ...config, capture: true });
        await text(scope, USHER_URL);
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
        assert.deepEqual(scope.events, []);
        assert.deepEqual(
            scope.captures.map((p) => p.text),
            [playlist],
        );
    });
});

describe('a failing hook never breaks the player', () => {
    /** Makes `scope.postMessage` throw for one kind of message, as when the page side is gone. */
    function failOn(scope: ReturnType<typeof fakeScope>, kind: string) {
        const post = scope.postMessage.bind(scope);
        scope.postMessage = (message) => {
            if ((message as { __adswap?: unknown }).__adswap === kind) throw new Error('postMessage failed');
            post(message);
        };
    }

    test('the media playlist is still served when the capture cannot be sent', async () => {
        const scope = fakeScope();
        installWorkerHook(scope, { ...config, capture: true });
        await text(scope, USHER_URL);
        failOn(scope, 'capture');
        assert.match(await text(scope, MAIN_MEDIA_URL), /^#EXTM3U/);
    });

    test('the master playlist is still served when the end of a break cannot be sent', async () => {
        const scope = await hooked();
        await text(scope, MAIN_MEDIA_URL);
        failOn(scope, 'ad-end');
        const other = USHER_URL.replace('somechannel', 'otherchannel');
        assert.match(await text(scope, other), /^#EXTM3U/);
    });

    test('a media playlist that cannot be handled is served as Twitch served it', async () => {
        const scope = await hooked();
        scope.setTimeout = () => {
            throw new Error('setTimeout failed');
        };
        assert.equal(await text(scope, MAIN_MEDIA_URL), AD_PLAYLIST);
    });

    test('a master playlist that cannot be handled is served as Twitch served it', async () => {
        const scope = await hooked();
        await text(scope, MAIN_MEDIA_URL);
        scope.clearTimeout = () => {
            throw new Error('clearTimeout failed');
        };
        const other = USHER_URL.replace('somechannel', 'otherchannel');
        assert.equal(await text(scope, other), MASTER);
    });

    test('a playlist that cannot be handled is shown once in the console, with debug logs off', async (t) => {
        const warn = t.mock.method(console, 'warn', () => {});
        const shown = () => warn.mock.calls.map(({ arguments: args }) => args.slice(2).join(' '));
        const scope = await hooked();
        scope.setTimeout = () => {
            throw new Error('setTimeout failed');
        };
        await text(scope, MAIN_MEDIA_URL);
        await text(scope, MAIN_MEDIA_URL);
        assert.deepEqual(shown(), ['media playlist: error player #1 Error: setTimeout failed']);
    });

    test('a master playlist that cannot be handled is shown in the console too', async (t) => {
        const warn = t.mock.method(console, 'warn', () => {});
        const scope = await hooked();
        await text(scope, MAIN_MEDIA_URL);
        scope.clearTimeout = () => {
            throw new Error('clearTimeout failed');
        };
        await text(scope, USHER_URL.replace('somechannel', 'otherchannel'));
        assert.equal(warn.mock.callCount(), 1);
        assert.equal(warn.mock.calls[0]!.arguments[2], 'master playlist: error');
    });

    test('a backup that fails, as they often do, is not shown in the console', async (t) => {
        const warn = t.mock.method(console, 'warn', () => {});
        const scope = fakeScope();
        const twitchFetch = scope.fetch;
        scope.fetch = (input, init) =>
            String(input).includes('backup.m3u8')
                ? Promise.reject(new TypeError('Failed to fetch'))
                : twitchFetch(input, init);
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        scope.twitch.gqlFails = true;
        await text(scope, MAIN_MEDIA_URL);
        assert.equal(warn.mock.callCount(), 0);
    });
});

describe('players gone for a long time', () => {
    /** A player of somechannel fetched at `Date.now()` 0, then the player moves to otherchannel `ms` later. */
    async function movedAfter(t: { mock: typeof mock }, ms: number) {
        t.mock.timers.enable({ apis: ['Date'], now: 0 });
        const scope = fakeScope({ mainHasAds: false });
        const twitchFetch = scope.fetch;
        // The other channel's variants have URLs of their own, as on Twitch.
        scope.fetch = (input, init) =>
            String(input).includes('otherchannel')
                ? Promise.resolve(new Response(MASTER.replaceAll('weaver/main', 'weaver/othermain')))
                : twitchFetch(input, init);
        installWorkerHook(scope, config);
        await text(scope, USHER_URL);
        await text(scope, MAIN_MEDIA_URL);
        t.mock.timers.tick(ms);
        await text(scope, USHER_URL.replace('somechannel', 'otherchannel'));
        scope.twitch.mainHasAds = true;
        return scope;
    }

    test('are forgotten: their playlist is no longer handled', async (t) => {
        const scope = await movedAfter(t, GONE_MS);
        assert.equal(await text(scope, MAIN_MEDIA_URL), AD_PLAYLIST);
    });

    test('are kept until then', async (t) => {
        const scope = await movedAfter(t, GONE_MS - 1);
        assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
    });
});

test("another player's playlist is lent without its side-by-side ad", async () => {
    const scope = fakeScope({ mainHasAds: false, backupHasAds: true });
    const range = '#EXT-X-DATERANGE:ID="m",CLASS="twitch-maf-ad",START-DATE="x",DURATION=60.000';
    const pbypUrl = USHER_URL.replace('sig=orig', 'sig=pbyp');
    const pbypMaster =
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,CODECS="avc1.4D401E",VIDEO="360p30"\nhttps://weaver/pbyp360.m3u8\n';
    const twitchFetch = scope.fetch;
    scope.fetch = async (input, init) => {
        const url = String(input);
        if (url === pbypUrl) return new Response(pbypMaster);
        if (url === 'https://weaver/pbyp360.m3u8')
            return new Response(CLEAN_PLAYLIST.replace('#EXTM3U\n', `#EXTM3U\n${range}\n`));
        return twitchFetch(input, init);
    };
    installWorkerHook(scope, config);
    for (const url of [USHER_URL, pbypUrl]) await text(scope, url);
    await text(scope, 'https://weaver/pbyp360.m3u8');
    scope.twitch.mainHasAds = true;
    assert.equal(await text(scope, MAIN_MEDIA_URL), CLEAN_PLAYLIST);
});

describe('notices about the small picture-by-picture player', () => {
    const tokenUrl = (type: string) =>
        USHER_URL.replace('token=orig', `token=${encodeURIComponent(JSON.stringify({ player_type: type }))}`);
    const SMALL_MEDIA_URL = 'https://weaver/small360.m3u8';
    const ALL_ADS = AD_PLAYLIST.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon');

    /** A main player and a small one, whose master URLs are given, and the notices posted. */
    async function players(overrides: Parameters<typeof fakeScope>[0], mainUrl: string, smallUrl: string) {
        const scope = fakeScope(overrides);
        const small = { playlist: CLEAN_PLAYLIST };
        const twitchFetch = scope.fetch;
        scope.fetch = async (input, init) => {
            const url = String(input);
            if (url === smallUrl) {
                return new Response(
                    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\n' + `${SMALL_MEDIA_URL}\n`,
                );
            }
            if (url === SMALL_MEDIA_URL) return new Response(small.playlist);
            return twitchFetch(input, init);
        };
        const notices: WorkerEvent[] = [];
        const post = scope.postMessage.bind(scope);
        scope.postMessage = (message) => {
            post(message);
            const event = message as WorkerEvent;
            if (/^ad-(start|swapped|stripped|shown)$/.test(event.__adswap)) notices.push(event);
        };
        installWorkerHook(scope, DEFAULT_CONFIG);
        await text(scope, mainUrl);
        await text(scope, smallUrl);
        const about = () => notices.splice(0).map((e) => `${e.__adswap}${'small' in e ? ' small' : ''}`);
        return { scope, small, about };
    }

    test('carry `small`, those about the main player do not', async () => {
        const run = await players({ backupHasAds: true }, tokenUrl('site'), tokenUrl('picture-by-picture'));
        await text(run.scope, MAIN_MEDIA_URL);
        assert.deepEqual(run.about(), ['ad-start', 'ad-stripped']);
        run.small.playlist = AD_PLAYLIST;
        await text(run.scope, SMALL_MEDIA_URL);
        assert.deepEqual(run.about(), ['ad-stripped small']);
        run.small.playlist = ALL_ADS;
        await text(run.scope, SMALL_MEDIA_URL);
        assert.ok(run.about().every((notice) => notice.endsWith(' small')));
    });

    test('include the start of a break and a swap', async () => {
        const run = await players({}, tokenUrl('site'), tokenUrl('picture-by-picture'));
        run.small.playlist = AD_PLAYLIST;
        await text(run.scope, SMALL_MEDIA_URL);
        assert.deepEqual(run.about(), ['ad-start small', 'ad-swapped small']);
    });

    test('include a player of unknown type beside a main one', async () => {
        const run = await players({}, tokenUrl('site'), USHER_URL.replace('sig=orig', 'sig=small'));
        run.small.playlist = AD_PLAYLIST;
        await text(run.scope, SMALL_MEDIA_URL);
        assert.deepEqual(run.about(), ['ad-start small', 'ad-swapped small']);
    });

    test('leave out a player of unknown type when no main player is known', async () => {
        const run = await players({}, USHER_URL, USHER_URL.replace('sig=orig', 'sig=other'));
        await text(run.scope, MAIN_MEDIA_URL);
        assert.deepEqual(run.about(), ['ad-start', 'ad-swapped']);
    });

    test('a swap for it leaves a main player shown a pre-roll whole to the pre-roll checks', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T10:00:00Z') });
        const run = await players(
            { mainPlaylist: ALL_ADS, backupHasAds: true },
            tokenUrl('site'),
            tokenUrl('picture-by-picture'),
        );
        await text(run.scope, MAIN_MEDIA_URL);
        await text(run.scope, SMALL_MEDIA_URL);
        run.about();

        run.scope.twitch.backupHasAds = false;
        run.small.playlist = AD_PLAYLIST;
        await text(run.scope, SMALL_MEDIA_URL);
        assert.deepEqual(run.about(), ['ad-swapped small']);
        // Its later refreshes, on its own backup, must not hand that backup to the main player either.
        await text(run.scope, SMALL_MEDIA_URL);
        run.about();

        assert.equal(await text(run.scope, MAIN_MEDIA_URL), ALL_ADS);
        assert.deepEqual(run.about(), []);
        t.mock.timers.tick(PROBE_MS);
        await text(run.scope, MAIN_MEDIA_URL);
        assert.deepEqual(run.scope.lastEvent, {
            __adswap: 'ad-swapped',
            channel: 'somechannel',
            playerType: 'site',
            preroll: true,
        });
    });
});
