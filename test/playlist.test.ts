import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    hasAds,
    parseAttributes,
    parseMasterPlaylist,
    pickVariant,
    stripAds,
    type Variant,
} from '../src/worker/playlist.ts';
import { AD_PLAYLIST, CLEAN_PLAYLIST, MASTER } from './fixtures.ts';

const variant = (height: number, frameRate: number): Variant => ({
    url: `${height}p${frameRate}`,
    height,
    frameRate,
    name: '',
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
            { url: 'https://weaver/main1080.m3u8', height: 1080, frameRate: 60, name: 'chunked' },
            { url: 'https://weaver/main480.m3u8', height: 480, frameRate: 30, name: '480p30' },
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
