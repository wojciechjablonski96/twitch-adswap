// Pure HLS playlist helpers.

export interface Variant {
    url: string;
    height: number;
    frameRate: number;
    /** The CODECS attribute, e.g. `avc1.64002A,mp4a.40.2`. */
    codecs: string;
}

/** Parses the attribute list of a tag such as `#EXT-X-STREAM-INF:A=1,B="x"`. */
export function parseAttributes(line: string): Record<string, string> {
    const result: Record<string, string> = {};
    const list = line.slice(line.indexOf(':') + 1);
    let pos = 0;
    while (pos < list.length) {
        const eq = list.indexOf('=', pos);
        if (eq === -1) break;
        const name = list.slice(pos, eq);
        let value: string;
        if (list[eq + 1] === '"') {
            const close = list.indexOf('"', eq + 2);
            const end = close === -1 ? list.length : close;
            value = list.slice(eq + 2, end);
            const comma = list.indexOf(',', end);
            pos = comma === -1 ? list.length : comma + 1;
        } else {
            const comma = list.indexOf(',', eq);
            const end = comma === -1 ? list.length : comma;
            value = list.slice(eq + 1, end);
            pos = end + 1;
        }
        result[name] = value;
    }
    return result;
}

export function parseMasterPlaylist(text: string): Variant[] {
    const lines = text.split('\n');
    const variants: Variant[] = [];
    for (const [i, line] of lines.entries()) {
        const url = (lines[i + 1] ?? '').trim();
        if (line.startsWith('#EXT-X-STREAM-INF') && url && !url.startsWith('#')) {
            const attrs = parseAttributes(line);
            variants.push({
                url,
                height: Number.parseInt((attrs.RESOLUTION ?? '').split('x')[1] ?? '', 10) || 0,
                frameRate: Number.parseFloat(attrs['FRAME-RATE'] ?? '') || 0,
                codecs: attrs.CODECS ?? '',
            });
        }
    }
    return variants;
}

/** True if the codecs list has HEVC video (used by Twitch for 1440p and above). */
export function isHevc(codecs: string): boolean {
    return /(^|,)\s*(hev1|hvc1)/.test(codecs);
}

function isAvc(codecs: string): boolean {
    return /(^|,)\s*avc1/.test(codecs);
}

/**
 * A copy of the master playlist in which every HEVC variant points to the H.264 variant of the closest resolution
 * (codecs and URL), or null if the master does not mix HEVC and H.264 variants. Backup streams are H.264 only, so the
 * player must decode H.264 before a backup playlist is spliced in.
 */
export function buildAvcMaster(text: string): string | null {
    const lines = text.split('\n');
    const entries = lines.flatMap((line, index) => {
        const url = (lines[index + 1] ?? '').trim();
        if (!line.startsWith('#EXT-X-STREAM-INF') || !url || url.startsWith('#')) return [];
        const attrs = parseAttributes(line);
        const [width = 0, height = 0] = (attrs.RESOLUTION ?? '').split('x').map((n) => Number.parseInt(n, 10) || 0);
        return [{ index, url, codecs: attrs.CODECS ?? '', area: width * height }];
    });
    const avc = entries.filter((e) => isAvc(e.codecs));
    const hevc = entries.filter((e) => isHevc(e.codecs));
    if (avc.length === 0 || hevc.length === 0) return null;

    for (const entry of hevc) {
        const distance = (e: (typeof avc)[number]) => Math.abs(e.area - entry.area);
        const closest = avc.reduce((best, e) => (distance(e) < distance(best) ? e : best), avc[0]!);
        lines[entry.index] = lines[entry.index]!.replace(/CODECS="[^"]*"/, `CODECS="${closest.codecs}"`);
        // The player needs every variant URL line to be unique; fetch ignores the trailing spaces.
        lines[entry.index + 1] = closest.url + ' '.repeat(entry.index + 1);
    }
    return lines.join('\n');
}

export function hasAds(text: string, markers: readonly string[]): boolean {
    return markers.some((marker) => text.includes(marker));
}

/** The `ROLL-TYPE` of the last stitched ad of a playlist (`PREROLL`, `MIDROLL`), for the debug log, or null if unknown. */
export function adRollType(text: string): string | null {
    let type: string | null = null;
    for (const line of text.split('\n')) {
        if (!line.startsWith('#EXT-X-DATERANGE:')) continue;
        const attributes = parseAttributes(line);
        if (attributes.CLASS === 'twitch-stitched-ad') type = attributes['X-TV-TWITCH-AD-ROLL-TYPE'] ?? type;
    }
    return type;
}

/**
 * `#EXT-X-DATERANGE` classes Twitch is known to use: its stitched ads, and ranges that are not ads (session, stream
 * source, ad quartiles, the plain `timestamp` ranges and so on).
 */
export const KNOWN_DATERANGE_CLASSES: ReadonlySet<string> = new Set([
    'twitch-stitched-ad',
    'twitch-session',
    'twitch-stream-source',
    'twitch-ad-quartile',
    'twitch-assignment',
    'twitch-maf-ad',
    'twitch-trigger',
    'timestamp',
]);

/** The `CLASS` values of the playlist's `#EXT-X-DATERANGE` tags that are not in `KNOWN_DATERANGE_CLASSES`. */
export function unknownDateRangeClasses(text: string): string[] {
    const classes = new Set<string>();
    for (const line of text.split('\n')) {
        if (!line.startsWith('#EXT-X-DATERANGE:')) continue;
        const name = parseAttributes(line).CLASS;
        if (name !== undefined && !KNOWN_DATERANGE_CLASSES.has(name)) classes.add(name);
    }
    return [...classes];
}

/**
 * `#EXT-X-DATERANGE` class of Twitch's side-by-side ads: the player shrinks the stream into a corner and plays an ad
 * beside it, while the stream itself stays live.
 */
export const SIDE_AD_CLASS = 'twitch-maf-ad';

/** The playlist without its `twitch-maf-ad` ranges, so the player keeps the stream full size. */
export function removeSideAds(text: string): string {
    if (!text.includes(SIDE_AD_CLASS)) return text;
    return text
        .split('\n')
        .filter((line) => !line.startsWith('#EXT-X-DATERANGE:') || parseAttributes(line).CLASS !== SIDE_AD_CLASS)
        .join('\n');
}

/** Live segments that must follow the ads, at the end of the playlist, for `adsOver`. */
export const MIN_TRAILING_LIVE = 2;

/**
 * True when a playlist with stitched ads shows they are over, though Twitch keeps them in it for about 30 s more: its
 * last `twitch-stream-source` range back to the live (`...STREAM-SOURCE="live"`) starts after every
 * `twitch-stitched-ad` range, and the playlist ends with at least `MIN_TRAILING_LIVE` live segments. False when
 * either range or its `START-DATE` is missing.
 */
export function adsOver(text: string): boolean {
    let lastAd = Number.NaN;
    let lastLive = Number.NaN;
    let trailingLive = 0;
    for (const line of text.split('\n')) {
        if (line.startsWith('#EXTINF')) {
            trailingLive = line.includes(',live') ? trailingLive + 1 : 0;
            continue;
        }
        if (!line.startsWith('#EXT-X-DATERANGE:')) continue;
        const attributes = parseAttributes(line);
        const start = Date.parse(attributes['START-DATE'] ?? '');
        if (attributes.CLASS === 'twitch-stitched-ad') {
            // An ad range with no date could be later than the live one: the ads are then not over.
            const at = Number.isNaN(start) ? Number.POSITIVE_INFINITY : start;
            lastAd = Number.isNaN(lastAd) ? at : Math.max(lastAd, at);
        } else if (attributes.CLASS === 'twitch-stream-source' && isLiveSource(attributes) && !Number.isNaN(start)) {
            lastLive = Number.isNaN(lastLive) ? start : Math.max(lastLive, start);
        }
    }
    return lastLive > lastAd && trailingLive >= MIN_TRAILING_LIVE;
}

function isLiveSource(attributes: Record<string, string>): boolean {
    return Object.entries(attributes).some(([name, value]) => name.endsWith('STREAM-SOURCE') && value === 'live');
}

/** The variant matching `wanted` exactly, otherwise the one with the closest height. */
export function pickVariant(variants: readonly Variant[], wanted?: Variant): Variant | undefined {
    if (!wanted) return variants[0];
    const exact = variants.find(
        (v) => v.height === wanted.height && Math.round(v.frameRate) === Math.round(wanted.frameRate),
    );
    if (exact) return exact;
    return [...variants].sort((a, b) => Math.abs(a.height - wanted.height) - Math.abs(b.height - wanted.height))[0];
}

/** Removes ad segments (EXTINF without the "live" title) and prefetch hints. */
export function stripAds(text: string): string {
    const lines = text.split('\n');
    const out: string[] = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i++]!;
        if (line.startsWith('#EXTINF') && !line.includes(',live')) {
            if (out.at(-1)?.startsWith('#EXT-X-PROGRAM-DATE-TIME')) out.pop();
            // Also skip the segment's URL line, and any tag or blank line between it and its #EXTINF.
            let next = i;
            while (next < lines.length && !isUrlLine(lines[next]!) && !lines[next]!.startsWith('#EXTINF')) next++;
            if (next < lines.length && isUrlLine(lines[next]!)) i = next + 1; // else only the #EXTINF goes
            continue;
        }
        if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) continue;
        out.push(line);
    }
    return out.join('\n');
}

/** True for the URL line of a segment: neither a tag nor blank. */
function isUrlLine(line: string): boolean {
    return line.trim() !== '' && !line.startsWith('#');
}

/**
 * The index of the URL line of the segment whose `#EXTINF` line is at `extinf`, past any tag or blank line between
 * them, or -1 if the next `#EXTINF` (or the end) comes first.
 */
function segmentUrlIndex(lines: string[], extinf: number): number {
    for (let i = extinf + 1; i < lines.length; i++) {
        if (isUrlLine(lines[i]!)) return i;
        if (lines[i]!.startsWith('#EXTINF')) return -1;
    }
    return -1;
}

/** True if the media playlist has at least one segment. */
export function hasSegments(text: string): boolean {
    return text.split('\n').some((line) => line.startsWith('#EXTINF'));
}

/**
 * The last live segment of a media playlist (its `#EXTINF` line, any tag between them and its URL line), or null if it
 * has none.
 */
export function lastLiveSegment(text: string): string | null {
    const lines = text.split('\n');
    for (let i = lines.length - 2; i >= 0; i--) {
        const line = lines[i]!;
        if (!line.startsWith('#EXTINF') || !line.includes(',live')) continue;
        const url = segmentUrlIndex(lines, i);
        if (url !== -1) return lines.slice(i, url + 1).join('\n');
    }
    return null;
}

/**
 * The time of the last `#EXT-X-PROGRAM-DATE-TIME` of a media playlist (the wall-clock start of its last segment), in
 * ms since the epoch, or null if it has none that parses.
 */
export function lastProgramTime(text: string): number | null {
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]!.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) continue;
        const time = Date.parse(lines[i]!.slice('#EXT-X-PROGRAM-DATE-TIME:'.length).trim());
        return Number.isNaN(time) ? null : time;
    }
    return null;
}

const DATE_TAG = '#EXT-X-PROGRAM-DATE-TIME:';

/** The numbering of the segments one player was served, kept by `renumber`. */
export interface SequenceTrack {
    /** The number served for each segment URL (the latest ones only). */
    seen: Map<string, number>;
    /** The number served for each live segment, by its `#EXT-X-PROGRAM-DATE-TIME` (the latest ones only). */
    dates: Map<number, number>;
    /** The highest number served, or null before the first playlist. */
    end: number | null;
    /**
     * The first segment served with the number `end` (the one the player has): its URL, its date if it is a live one, and
     * its duration in ms. Null before the first playlist.
     */
    last: { url: string; date: number | null; duration: number } | null;
}

const TRACKED_SEGMENTS = 200;

/**
 * How many segments a new source lined up by date may end before the last one served (the player waits for the next),
 * or after it (the player gets those it missed). Past that, its last segment comes right after the last one served.
 */
const MAX_SEGMENTS_BEHIND = 1;
const MAX_SEGMENTS_AHEAD = 4;

/** A segment of another source that starts at most this long before the end of the last one served follows it. */
const DATE_TOLERANCE_MS = 100;

export function createSequenceTrack(): SequenceTrack {
    return { seen: new Map(), dates: new Map(), end: null, last: null };
}

/**
 * Renumbers a media playlist (`#EXT-X-MEDIA-SEQUENCE`) so that its player sees one stream whose numbers only grow,
 * whichever playlist it comes from: its own, a backup's or another player's, each numbered on its own. A player
 * takes a segment with a lower number than one it already has for an old one: served a playlist numbered lower than
 * the previous one, it waits, stalled, for numbers it will never get. The live segment that follows the last one served
 * gets the next number (`startAfterLast`): ads between the two, which the player was spared, are numbered as old ones.
 * Else a segment served before keeps its number; in a playlist with none of them (a new source, or another quality of
 * the same one), a live segment of a date served before gets the number that date had, so nothing is played twice or
 * skipped. If no date matches, or the player would wait too
 * long or fall behind the live, the last segment comes right after the last one served, and the older ones of the new
 * source are left behind it. Numbers cannot be negative: after a playlist that started at 0 (a
 * pre-roll does, with a few segments), the oldest segments of a longer new source are left out.
 */
export function renumber(text: string, track: SequenceTrack): string {
    const lines = text.split('\n');
    const header = lines.findIndex((line) => line.startsWith('#EXT-X-MEDIA-SEQUENCE:'));
    if (header === -1) return text;
    const first = Number.parseInt(lines[header]!.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10);
    if (!Number.isFinite(first)) return text;
    const segments: string[] = [];
    /** The date of each live segment. An ad has the date of the live it covers: null. */
    const dates: (number | null)[] = [];
    const live: boolean[] = [];
    let duration = 0;
    let date: number | null = null;
    for (let i = 0; i < lines.length - 1; i++) {
        const line = lines[i]!;
        if (line.startsWith(DATE_TAG)) date = Date.parse(line.slice(DATE_TAG.length).trim()) || null;
        if (!line.startsWith('#EXTINF')) continue;
        const url = segmentUrlIndex(lines, i);
        if (url === -1) continue;
        segments.push(lines[url]!.trim());
        duration = Number.parseFloat(line.slice('#EXTINF:'.length)) * 1000 || 0;
        live.push(line.includes(',live'));
        dates.push(live.at(-1) ? date : null);
        date = null;
    }
    if (segments.length === 0) return text;

    const known = segments.findIndex((url) => track.seen.has(url));
    const next = startAfterLast(segments, live, dates, track);
    let start: number;
    if (next !== null && (known !== -1 || inReach(next, segments.length, track.end!))) start = next;
    else if (known !== -1) start = track.seen.get(segments[known]!)! - known;
    else if (track.end === null) start = first;
    else start = startByDate(dates, track, track.end) ?? track.end + 1 - (segments.length - 1);

    const dropped = Math.max(0, -start);
    segments.slice(dropped).forEach((url, i) => {
        track.seen.delete(url);
        track.seen.set(url, start + dropped + i);
        const at = dates[dropped + i];
        if (at == null) return;
        track.dates.delete(at);
        track.dates.set(at, start + dropped + i);
    });
    keepNewest(track.seen);
    keepNewest(track.dates);
    const end = start + segments.length - 1;
    const url = segments.at(-1)!;
    // A segment with the number of another one, served before, never reaches the player: it is not the last one it has.
    if (track.end === null || end > track.end || (end === track.end && url === track.last?.url)) {
        track.end = end;
        // The last live segment a player is held on is served again without its date (`strip`): it keeps it.
        const known = track.last?.url === url ? track.last.date : null;
        track.last = { url, date: dates.at(-1) ?? known, duration };
    }

    if (start === first) return text;
    lines[header] = `#EXT-X-MEDIA-SEQUENCE:${start + dropped}`;
    return dropFirstSegments(lines, dropped).join('\n');
}

/**
 * The number of the first segment of a playlist in which the live segment after the last one served gets the next
 * number, or null if the playlist does not tell where the player is. After a live segment, the ads before the next live
 * one are passed over: the player was served the stream without them (stripped, or a backup in their place). They are
 * not when no live segment follows them (the ad is left in), nor after an ad, which the player is then shown whole.
 */
function startAfterLast(
    segments: readonly string[],
    live: readonly boolean[],
    dates: readonly (number | null)[],
    { end, last }: SequenceTrack,
): number | null {
    if (end === null || last === null) return null;
    let at = segments.lastIndexOf(last.url);
    if (at === -1 && last.date !== null) at = dates.lastIndexOf(last.date);
    if (at !== -1) {
        const next = live[at] ? live.indexOf(true, at + 1) : -1;
        return next === -1 ? end - at : end + 1 - next;
    }
    if (last.date === null) return null;
    const over = last.date + last.duration - DATE_TOLERANCE_MS;
    const next = dates.findIndex((date) => date !== null && date > last.date! && date >= over);
    return next === -1 ? null : end + 1 - next;
}

/** Whether a new source numbered from `start` ends close enough to the last segment served (`MAX_SEGMENTS_AHEAD`). */
function inReach(start: number, length: number, end: number): boolean {
    const ahead = start + length - 1 - end;
    return ahead >= -MAX_SEGMENTS_BEHIND && ahead <= MAX_SEGMENTS_AHEAD;
}

/** The number of the first segment of a new source, from the last date it shares with the segments served, or null. */
function startByDate(dates: readonly (number | null)[], track: SequenceTrack, end: number): number | null {
    for (let i = dates.length - 1; i >= 0; i--) {
        const served = dates[i] == null ? undefined : track.dates.get(dates[i]!);
        if (served === undefined) continue;
        const start = served - i;
        return inReach(start, dates.length, end) ? start : null;
    }
    return null;
}

function keepNewest(numbers: Map<unknown, number>): void {
    for (const key of numbers.keys()) {
        if (numbers.size <= TRACKED_SEGMENTS) break;
        numbers.delete(key);
    }
}

/** `lines` without the first `count` segments: their `#EXTINF` to URL lines, and the date right before them. */
function dropFirstSegments(lines: string[], count: number): string[] {
    const out: string[] = [];
    let left = count;
    let next = 0;
    for (const [i, line] of lines.entries()) {
        if (i < next) continue; // in a segment left out
        const url = left > 0 && line.startsWith('#EXTINF') ? segmentUrlIndex(lines, i) : -1;
        if (url === -1) {
            out.push(line);
            continue;
        }
        if (out.at(-1)?.startsWith('#EXT-X-PROGRAM-DATE-TIME')) out.pop();
        next = url + 1;
        left--;
    }
    return out;
}
