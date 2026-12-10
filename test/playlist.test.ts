import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    buildAvcMaster,
    hasAds,
    isHevc,
    parseAttributes,
    parseMasterPlaylist,
    pickVariant,
    stripAds,
    type Variant,
} from '../src/worker/playlist.ts';
import { AD_PLAYLIST, CLEAN_PLAYLIST, HEVC_MASTER, MAIN_MEDIA_URL, MASTER } from './fixtures.ts';

const variant = (height: number, frameRate: number): Variant => ({
    url: `${height}p${frameRate}`,
    height,
    frameRate,
    name: '',
    codecs: '',
});

describe('parseAttributes', () => {
    test('reads quoted and unquoted values', () => {
        assert.deepEqual(parseAttributes('#TAG:A=1,B="x,y",C=z'), { A: '1', B: 'x,y', C: 'z' });
    });

    test('copes with empty values, an unterminated quote and a missing value', () => {
        assert.deepEqual(parseAttributes('#TAG:A=,B="open'), { A: '', B: 'open' });
        assert.deepEqual(parseAttributes('#TAG:A=1,JUNK'), { A: '1' });
        assert.deepEqual(parseAttributes('#TAG'), {});
    });
});

describe('parseMasterPlaylist', () => {
    test('reads every variant with its resolution and frame rate', () => {
        assert.deepEqual(parseMasterPlaylist(MASTER), [
            { url: 'https://weaver/main1080.m3u8', height: 1080, frameRate: 60, name: 'chunked', codecs: '' },
            { url: 'https://weaver/main480.m3u8', height: 480, frameRate: 30, name: '480p30', codecs: '' },
        ]);
    });

    test('skips a STREAM-INF without a URL', () => {
        assert.deepEqual(parseMasterPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1x1\n#EXT-X-OTHER'), []);
    });
});

describe('hasAds', () => {
    test('finds any of the markers', () => {
        assert.equal(hasAds(AD_PLAYLIST, ['stitched']), true);
        assert.equal(hasAds(CLEAN_PLAYLIST, ['stitched']), false);
    });
});

describe('pickVariant', () => {
    const variants = [variant(1080, 60), variant(720, 30), variant(480, 30)];

    test('prefers an exact match', () => {
        assert.equal(pickVariant(variants, variant(720, 30)), variants[1]);
    });

    test('falls back to the closest height', () => {
        assert.equal(pickVariant(variants, variant(900, 60)), variants[0]);
        assert.equal(pickVariant(variants, variant(540, 30)), variants[2]);
    });

    test('without a wanted variant returns the first one', () => {
        assert.equal(pickVariant(variants), variants[0]);
        assert.equal(pickVariant([], variant(720, 30)), undefined);
    });
});

describe('stripAds', () => {
    test('removes ad segments, their timestamps and prefetch hints', () => {
        assert.equal(
            stripAds(AD_PLAYLIST),
            '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-PROGRAM-DATE-TIME:b\n#EXTINF:2.000,live\nhttps://live.ts',
        );
    });

    test('leaves a clean playlist untouched', () => {
        assert.equal(stripAds(CLEAN_PLAYLIST), CLEAN_PLAYLIST);
    });
});

describe('isHevc', () => {
    test('recognizes hvc1 and hev1, wherever they are in the list', () => {
        assert.equal(isHevc('hvc1.1.2.L150,mp4a.40.2'), true);
        assert.equal(isHevc('mp4a.40.2, hev1.1.6.L93'), true);
        assert.equal(isHevc('avc1.64002A,mp4a.40.2'), false);
        assert.equal(isHevc(''), false);
    });
});

describe('buildAvcMaster', () => {
    test('points HEVC variants to the closest H.264 variant, with unique URL lines', () => {
        const out = buildAvcMaster(HEVC_MASTER)!;
        const lines = out.split('\n');
        assert.equal(
            lines[1],
            '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=2560x1440,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked"',
        );
        assert.equal(lines[2], MAIN_MEDIA_URL + '  ');
        assert.equal(lines[4], MAIN_MEDIA_URL);
        assert.equal(new Set([lines[2], lines[4]]).size, 2);
    });

    test('picks the H.264 variant closest in resolution', () => {
        const master =
            '#EXTM3U\n' +
            '#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="hev1.1"\nhevc\n' +
            '#EXT-X-STREAM-INF:RESOLUTION=852x480,CODECS="avc1.4D401F"\nlow\n' +
            '#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002A"\nhigh\n';
        assert.ok(buildAvcMaster(master)!.split('\n')[2]!.startsWith('high '));
    });

    test('is null unless HEVC and H.264 variants are mixed', () => {
        assert.equal(buildAvcMaster(MASTER), null);
        assert.equal(buildAvcMaster(HEVC_MASTER.replace('avc1.64002A', 'hvc1.2')), null);
    });
});
