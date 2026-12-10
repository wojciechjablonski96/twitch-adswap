// Pure HLS playlist helpers.

export interface Variant {
    url: string;
    height: number;
    frameRate: number;
    name: string;
}

/** Parses the attribute list of a tag such as `#EXT-X-STREAM-INF:A=1,B="x"`. */
export function parseAttributes(line: string): Record<string, string> {
    const result: Record<string, string> = {};
    const list = line.slice(line.indexOf(':') + 1);
    for (const match of list.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
        result[match[1]!] = match[2]!.replace(/^"|"$/g, '');
    }
    return result;
}

export function parseMasterPlaylist(text: string): Variant[] {
    const lines = text.split('\n');
    const variants: Variant[] = [];
    lines.forEach((line, i) => {
        if (!line.startsWith('#EXT-X-STREAM-INF')) return;
        const url = (lines[i + 1] ?? '').trim();
        if (!url || url.startsWith('#')) return;
        const attrs = parseAttributes(line);
        variants.push({
            url,
            height: parseInt((attrs.RESOLUTION ?? '').split('x')[1] ?? '', 10) || 0,
            frameRate: parseFloat(attrs['FRAME-RATE'] ?? '') || 0,
            name: attrs.VIDEO ?? '',
        });
    });
    return variants;
}

export function hasAds(text: string, markers: readonly string[]): boolean {
    return markers.some((marker) => text.includes(marker));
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
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.startsWith('#EXTINF') && !line.includes(',live')) {
            if (out.at(-1)?.startsWith('#EXT-X-PROGRAM-DATE-TIME')) out.pop();
            i++; // also skip the segment URL line
            continue;
        }
        if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) continue;
        out.push(line);
    }
    return out.join('\n');
}
