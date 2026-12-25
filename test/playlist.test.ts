import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    adRollType,
    adsOver,
    buildAvcMaster,
    createSequenceTrack,
    hasAds,
    isHevc,
    lastLiveSegment,
    lastProgramTime,
    parseAttributes,
    parseMasterPlaylist,
    pickVariant,
    removeSideAds,
    renumber,
    stripAds,
    unknownDateRangeClasses,
    type Variant,
} from '../src/worker/playlist.ts';
import { AD_PLAYLIST, ADS_OVER_PLAYLIST, CLEAN_PLAYLIST, HEVC_MASTER, MAIN_MEDIA_URL, MASTER } from './fixtures.ts';

const variant = (height: number, frameRate: number): Variant => ({
    url: `${height}p${frameRate}`,
    height,
    frameRate,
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
            { url: 'https://weaver/main1080.m3u8', height: 1080, frameRate: 60, codecs: '' },
            { url: 'https://weaver/main480.m3u8', height: 480, frameRate: 30, codecs: '' },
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

describe('unknownDateRangeClasses', () => {
    test('lists each class Twitch is not known to use, once', () => {
        const text =
            '#EXTM3U\n' +
            '#EXT-X-DATERANGE:ID="a",CLASS="twitch-stitched-ad",START-DATE="x"\n' +
            '#EXT-X-DATERANGE:ID="b",CLASS="twitch-new-thing"\n' +
            '#EXT-X-DATERANGE:ID="c",CLASS="twitch-stream-source"\n' +
            '#EXT-X-DATERANGE:ID="d",CLASS="twitch-new-thing"\n' +
            '#EXT-X-DATERANGE:ID="e"\n' +
            '#EXT-X-DATERANGE:ID="f",CLASS="timestamp"\n' +
            '#EXTINF:2.000,live\nhttps://live.ts';
        assert.deepEqual(unknownDateRangeClasses(text), ['twitch-new-thing']);
        assert.deepEqual(unknownDateRangeClasses(ADS_OVER_PLAYLIST), []);
    });
});

describe('removeSideAds', () => {
    test('drops only the twitch-maf-ad ranges', () => {
        const side = '#EXT-X-DATERANGE:ID="m",CLASS="twitch-maf-ad",START-DATE="x",X-TV-TWITCH-AD-POD-LENGTH="1"';
        const other = '#EXT-X-DATERANGE:ID="s",CLASS="twitch-stream-source",START-DATE="x"';
        const text = `#EXTM3U\n${side}\n${other}\n#EXTINF:2.000,live\nhttps://live.ts`;
        assert.equal(removeSideAds(text), `#EXTM3U\n${other}\n#EXTINF:2.000,live\nhttps://live.ts`);
        assert.equal(removeSideAds(CLEAN_PLAYLIST), CLEAN_PLAYLIST);
    });
});

describe('adsOver', () => {
    test('is true once the live marker follows every ad and two live segments end the playlist', () => {
        assert.equal(adsOver(ADS_OVER_PLAYLIST), true);
    });

    test('is false with fewer trailing live segments', () => {
        const oneLive = ADS_OVER_PLAYLIST.replace('#EXTINF:2.000,live\nhttps://live.ts\n', '');
        assert.equal(adsOver(oneLive), false);
        assert.equal(adsOver(`${ADS_OVER_PLAYLIST}\n#EXTINF:2.000,Amazon\nhttps://ad2.ts`), false);
    });

    test('is false when an ad starts after the live marker, or has no date', () => {
        const later = ADS_OVER_PLAYLIST.replace(
            '#EXTINF:2.000,Amazon',
            '#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad",START-DATE="2026-12-15T20:01:00.000Z"\n#EXTINF:2.000,Amazon',
        );
        assert.equal(adsOver(later), false);
        assert.equal(adsOver(ADS_OVER_PLAYLIST.replace('START-DATE="2026-12-15T20:00:00.000Z",', '')), false);
    });

    test('is false without a live marker, with another source, or without an ad range', () => {
        assert.equal(adsOver(AD_PLAYLIST), false);
        assert.equal(adsOver(ADS_OVER_PLAYLIST.replace('STREAM-SOURCE="live"', 'STREAM-SOURCE="ad"')), false);
        assert.equal(adsOver(ADS_OVER_PLAYLIST.replace('CLASS="twitch-stitched-ad"', 'CLASS="other"')), false);
        assert.equal(adsOver(CLEAN_PLAYLIST), false);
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

    test('removes the URL of an ad segment even when tags sit between it and its #EXTINF', () => {
        const playlist = [
            '#EXTM3U',
            '#EXTINF:2.000,',
            '#EXT-X-BYTERANGE:1000@0',
            'https://ad.ts',
            '#EXTINF:2.000,live',
            'https://live.ts',
        ].join('\n');
        assert.equal(stripAds(playlist), '#EXTM3U\n#EXTINF:2.000,live\nhttps://live.ts');
    });

    test('keeps the next segment and its tags when an ad segment has no URL', () => {
        const live = ['#EXT-X-DISCONTINUITY', '#EXT-X-PROGRAM-DATE-TIME:b', '#EXTINF:2.000,live', 'https://live.ts'];
        assert.equal(stripAds(['#EXTM3U', '#EXTINF:2.000,', ...live].join('\n')), ['#EXTM3U', ...live].join('\n'));
        assert.equal(stripAds('#EXTM3U\n#EXTINF:2.000,\n#EXT-X-ENDLIST\n'), '#EXTM3U\n#EXT-X-ENDLIST\n');
    });

    test('removes an ad segment of a CRLF playlist with the tags before its URL', () => {
        const playlist =
            '#EXTM3U\r\n#EXTINF:2.000,\r\n#EXT-X-DISCONTINUITY\r\nhttps://ad.ts\r\n#EXTINF:2.000,live\r\nhttps://live.ts\r\n';
        assert.equal(stripAds(playlist), '#EXTM3U\r\n#EXTINF:2.000,live\r\nhttps://live.ts\r\n');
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

describe('lastProgramTime', () => {
    test('is the time of the last program date-time line', () => {
        const text =
            '#EXTM3U\n#EXT-X-PROGRAM-DATE-TIME:2026-12-19T10:00:00.000Z\n#EXTINF:2.000,live\nhttps://a.ts\n' +
            '#EXT-X-PROGRAM-DATE-TIME:2026-12-19T10:00:02.000Z\n#EXTINF:2.000,live\nhttps://b.ts';
        assert.equal(lastProgramTime(text), Date.parse('2026-12-19T10:00:02.000Z'));
    });

    test('is null without one, or when the last one does not parse', () => {
        assert.equal(lastProgramTime(CLEAN_PLAYLIST), null);
        assert.equal(lastProgramTime(AD_PLAYLIST), null);
    });
});

describe('lastLiveSegment', () => {
    test('is the last live #EXTINF line and its URL line', () => {
        const playlist = '#EXTM3U\n#EXTINF:2.000,live\nhttps://a.ts\n#EXTINF:2.000,live\nhttps://b.ts\n';
        assert.equal(lastLiveSegment(playlist), '#EXTINF:2.000,live\nhttps://b.ts');
        assert.equal(lastLiveSegment('#EXTM3U\n#EXTINF:2.000,\nhttps://ad.ts\n'), null);
    });

    test('keeps the tags between the #EXTINF line and its URL line', () => {
        const playlist =
            '#EXTM3U\n#EXTINF:2.000,live\nhttps://a.ts\n#EXTINF:2.000,live\n#EXT-X-BITRATE:1\nhttps://b.ts\n';
        assert.equal(lastLiveSegment(playlist), '#EXTINF:2.000,live\n#EXT-X-BITRATE:1\nhttps://b.ts');
    });

    test('skips a live #EXTINF line with no URL after it', () => {
        const playlist = '#EXTM3U\n#EXTINF:2.000,live\nhttps://a.ts\n#EXTINF:2.000,live\n#EXT-X-BITRATE:1\n';
        assert.equal(lastLiveSegment(playlist), '#EXTINF:2.000,live\nhttps://a.ts');
    });
});

describe('adRollType', () => {
    test('is the roll type of the last stitched ad, or null', () => {
        const ad = (type: string) => `#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="${type}"`;
        assert.equal(adRollType(['#EXTM3U', ad('PREROLL'), ad('MIDROLL')].join('\n')), 'MIDROLL');
        assert.equal(adRollType(AD_PLAYLIST), null);
        assert.equal(adRollType(CLEAN_PLAYLIST), null);
    });
});

describe('renumber', () => {
    const playlist = (sequence: number, segments: string[]) =>
        [
            '#EXTM3U',
            `#EXT-X-MEDIA-SEQUENCE:${sequence}`,
            ...segments.flatMap((name) => ['#EXTINF:2.000,live', `https://video.test/${name}.ts`]),
            '',
        ].join('\n');
    const sequenceOf = (text: string) => Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)![1]);

    test('leaves the numbers of a single source as they are', () => {
        const track = createSequenceTrack();
        const first = playlist(100, ['a1', 'a2', 'a3']);
        assert.equal(renumber(first, track), first);
        const next = playlist(101, ['a2', 'a3', 'a4']);
        assert.equal(renumber(next, track), next);
    });

    test('numbers a new source, even one numbered lower, right after the last segment served', () => {
        const track = createSequenceTrack();
        renumber(playlist(7375, ['b1', 'b2', 'b3']), track); // b3 is 7377
        const own = renumber(playlist(21, ['o1', 'o2', 'o3']), track);
        assert.equal(sequenceOf(own), 7376); // o3 is 7378
        // Its refreshes keep that numbering.
        assert.equal(sequenceOf(renumber(playlist(22, ['o2', 'o3', 'o4']), track)), 7377);
    });

    describe('lines a new source up by the date of its segments', () => {
        /** Segments of 2 s from second `from` to second `to`, with addresses of their own (`name`). */
        const dated = (name: string, sequence: number, from: number, to: number, title = 'live') => {
            const lines = ['#EXTM3U', `#EXT-X-MEDIA-SEQUENCE:${sequence}`];
            for (let s = from; s <= to; s += 2) {
                lines.push(`#EXT-X-PROGRAM-DATE-TIME:2026-12-24T10:00:${String(s).padStart(2, '0')}.000Z`);
                lines.push(`#EXTINF:2.000,${title}`, `https://video.test/${name}${s}.ts`);
            }
            return lines.join('\n');
        };

        test('another quality of the stream keeps its numbers: nothing repeated or skipped', () => {
            for (const to of [18, 20, 22, 24]) {
                const track = createSequenceTrack();
                renumber(dated('high', 100, 10, 20), track); // 20 s is 105
                const low = dated('low', 100, 10, to);
                assert.equal(renumber(low, track), low, `up to ${to} s`);
            }
        });

        test('a backup numbered on its own too', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track);
            assert.equal(sequenceOf(renumber(dated('backup', 7, 10, 20), track)), 100); // 20 s is 105 again
        });

        test('not when the player would wait too long, or miss the live, for it', () => {
            for (const [from, to] of [
                [4, 16], // 2 segments before the last one served
                [20, 30], // 5 after it
            ] as const) {
                const track = createSequenceTrack();
                renumber(dated('own', 100, 10, 20), track);
                const backup = dated('backup', 7, from, to);
                renumber(backup, track);
                assert.equal(track.end, 106, `${from} to ${to} s`);
            }
        });

        test('up to 4 segments after the last one served', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track);
            renumber(dated('backup', 7, 18, 28), track);
            assert.equal(track.end, 109);
        });

        test('never below 0', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 0, 18, 20), track); // 20 s is 1
            assert.equal(renumber(dated('backup', 50, 10, 22), track), dated('backup', 0, 18, 22));
        });

        test('the live after an ad the player was spared comes next, the ad behind it', () => {
            for (const source of ['own', 'other']) {
                const track = createSequenceTrack();
                renumber(dated('own', 100, 10, 20), track); // 20 s is 105
                const ad = dated('ad', 0, 22, 26, 'Amazon').split('\n').slice(2);
                const back = [dated(source, 7, 14, 20), ...ad, ...dated(source, 0, 28, 30).split('\n').slice(2)];
                assert.equal(sequenceOf(renumber(back.join('\n'), track)), 99, source); // 28 s is 106
                assert.equal(track.end, 107, source);
            }
        });

        test('an ad with no live after it comes next: it is left in', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track);
            const ad = dated('ad', 0, 22, 26, 'Amazon').split('\n').slice(2);
            renumber([dated('own', 100, 10, 20), ...ad].join('\n'), track);
            assert.equal(track.end, 108);
            // So does the live after it, though it follows a live segment served before the ad.
            const live = dated('own', 0, 28, 28).split('\n').slice(2);
            renumber([dated('own', 100, 10, 20), ...ad, ...live].join('\n'), track);
            assert.equal(track.end, 109);
        });

        test('the rest of an ad the player is served comes next, not the live after it', () => {
            const track = createSequenceTrack();
            const ad = (to: number) => dated('ad', 0, 22, to, 'Amazon').split('\n').slice(2);
            renumber([dated('own', 100, 10, 20), ...ad(24)].join('\n'), track); // 24 s is 107
            const live = dated('own', 0, 28, 28).split('\n').slice(2);
            renumber([dated('own', 100, 10, 20), ...ad(26), ...live].join('\n'), track);
            assert.equal(track.seen.get('https://video.test/ad26.ts'), 108);
            assert.equal(track.end, 109);
        });

        test('a player held on its last live segment, served again with no date, is spared the ad too', () => {
            const track = createSequenceTrack();
            renumber(dated('backup', 7, 10, 20), track); // 20 s is 12
            renumber(playlist(50, ['backup20']), track);
            const ad = dated('ad', 0, 22, 26, 'Amazon').split('\n').slice(2);
            const live = dated('own', 0, 28, 30).split('\n').slice(2);
            renumber([dated('own', 100, 10, 20), ...ad, ...live].join('\n'), track);
            assert.equal(track.seen.get('https://video.test/own28.ts'), 13);
            assert.equal(track.end, 14);
        });

        test('the segment after the same one of another source comes next, whatever their durations', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track);
            const shorter = dated('backup', 7, 10, 22).replace('10:00:22.000Z', '10:00:21.500Z');
            renumber(shorter, track);
            assert.equal(track.end, 106);
        });

        test('a segment that starts a few ms before the last one is over comes next', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track);
            const backup = dated('backup', 7, 18, 24).replaceAll(/:(\d\d)\.000Z/g, (_, s) => `:${Number(s) - 1}.950Z`);
            renumber(backup, track);
            assert.equal(track.seen.get('https://video.test/backup22.ts'), 106);
        });

        test('a segment that starts before the last one served is over does not come next', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track); // over at 22 s
            renumber(dated('backup', 7, 15, 23), track); // 21 s would play 1 s again
            assert.equal(track.seen.get('https://video.test/backup21.ts'), 105);
            assert.equal(track.end, 106);
        });

        const tail = (name: string, from: number, to: number, title = 'live') =>
            dated(name, 0, from, to, title).split('\n').slice(2);

        test('the same segment of another source is found by its date, though the next starts early', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track); // 20 s is 105
            renumber(dated('backup', 7, 10, 24).replace('10:00:22.000Z', '10:00:21.500Z'), track);
            assert.equal(track.seen.get('https://video.test/backup22.ts'), 106);
        });

        test('a segment is over after its own duration', () => {
            const track = createSequenceTrack();
            const long = (text: string) => text.replaceAll('#EXTINF:2.000', '#EXTINF:4.000');
            renumber(long(dated('own', 100, 10, 20)), track); // over at 24 s
            renumber(dated('backup', 7, 22, 26), track); // no 20 s in it
            assert.equal(track.seen.get('https://video.test/backup24.ts'), 106);
        });

        test('a segment that starts half a second before the last one is over does not come next', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track);
            const backup = dated('backup', 7, 18, 24).replaceAll(/:(\d\d)\.000Z/g, (_, s) => `:${Number(s) - 1}.500Z`);
            renumber(backup, track); // 21.5 s is not next, 23.5 s is
            assert.equal(track.seen.get('https://video.test/backup24.ts'), 106);
        });

        test('a player that missed refreshes is still spared the ad in a playlist it knows', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track); // 20 s is 105
            renumber(
                [dated('own', 100, 10, 20), ...tail('ad', 22, 26, 'Amazon'), ...tail('own', 28, 40)].join('\n'),
                track,
            );
            assert.equal(track.seen.get('https://video.test/own28.ts'), 106);
        });

        test('a source that has nothing after the last segment served yet repeats its numbers', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track);
            renumber(dated('backup', 7, 16, 18), track); // a source 2 s behind
            assert.equal(track.seen.get('https://video.test/backup18.ts'), 104);
            assert.equal(track.end, 105);
        });

        test('after an ad served last, the date of the live before it is not taken for its own', () => {
            const track = createSequenceTrack();
            renumber(dated('own', 100, 10, 20), track);
            renumber([dated('own', 100, 10, 20), ...tail('ad', 22, 24, 'Amazon')].join('\n'), track); // ad24 is 107
            assert.equal(track.last?.date, null);
        });

        test('a live segment numbered like an ad the player already has is not taken for the last one served', () => {
            const track = createSequenceTrack();
            const ad = tail('ad', 12, 14, 'Amazon');
            // The ad is left in: 14 s is 102.
            renumber([dated('own', 100, 10, 10), ...ad].join('\n'), track);
            // Then stripped again: 18 s is 102 too, which the player already has.
            renumber([dated('own', 100, 10, 10), ...tail('own', 16, 18)].join('\n'), track);
            // Left as it is once the ad is over: every live segment after the ad is new to the player.
            renumber([dated('own', 100, 10, 10), ...ad, ...tail('own', 16, 20)].join('\n'), track);
            assert.equal(track.seen.get('https://video.test/own16.ts'), 103);
            assert.equal(track.end, 105);
        });

        test('never on an ad: it has the date of the live it covers', () => {
            const track = createSequenceTrack();
            renumber(dated('ad', 100, 10, 20, 'Amazon'), track);
            renumber(dated('backup', 7, 10, 20), track);
            assert.equal(track.end, 106);
        });
    });

    test('numbers segments by their URL line when tags precede it', () => {
        const track = createSequenceTrack();
        const tagged = (sequence: number, segments: string[]) =>
            playlist(sequence, segments).replaceAll('live\n', 'live\n#EXT-X-BITRATE:1\n');
        renumber(tagged(10, ['t1', 't2']), track);
        assert.deepEqual([...track.seen.keys()], ['https://video.test/t1.ts', 'https://video.test/t2.ts']);
        // A new source numbered lower comes right after t2.
        assert.equal(sequenceOf(renumber(tagged(3, ['u1', 'u2']), track)), 11);
    });

    test('keeps the numbers when ad segments are stripped from the window', () => {
        const track = createSequenceTrack();
        renumber(playlist(10, ['l1', 'l2']), track);
        // l3 follows l2 once the ads between them are gone.
        assert.equal(sequenceOf(renumber(playlist(13, ['l2', 'l3']), track)), 11);
    });

    test('never numbers below 0: the oldest segments of a longer new source are left out', () => {
        const track = createSequenceTrack();
        // A pre-roll starts at 0 with a few segments; a backup has more of them.
        renumber(playlist(0, ['ad1', 'ad2']), track);
        assert.equal(
            renumber(playlist(5000, ['b1', 'b2', 'b3', 'b4', 'b5']), track),
            playlist(0, ['b3', 'b4', 'b5']), // b5 is 2, right after ad2
        );
        assert.equal(
            renumber(playlist(5001, ['b2', 'b3', 'b4', 'b5', 'b6']), track),
            playlist(0, ['b3', 'b4', 'b5', 'b6']),
        );
        assert.equal(renumber(playlist(5003, ['b4', 'b5', 'b6', 'b7']), track), playlist(1, ['b4', 'b5', 'b6', 'b7']));
    });

    test('leaves out the date of a segment with it, and keeps the other tags', () => {
        const track = createSequenceTrack();
        renumber(playlist(0, ['ad1']), track);
        const dated = (names: string[]) =>
            names.flatMap((name) => [
                `#EXT-X-PROGRAM-DATE-TIME:${name}`,
                '#EXTINF:2.000,live',
                '#EXT-X-BITRATE:1',
                `https://video.test/${name}.ts`,
            ]);
        const source = (sequence: number, names: string[]) =>
            ['#EXTM3U', `#EXT-X-MEDIA-SEQUENCE:${sequence}`, '#EXT-X-DATERANGE:ID="s"', ...dated(names)].join('\n');
        assert.equal(renumber(source(50, ['b1', 'b2', 'b3']), track), source(0, ['b2', 'b3']));
    });
});
