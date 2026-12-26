// The AdSwap for Twitch logo, drawn from code: a play button inside two arrows that swap, on a rounded square.
// `iconPng` rasterizes it (no dependencies) for the extension icons; `ICON_SVG` is the same drawing as SVG.

import { crc32, deflateSync } from 'node:zlib';

/** The sizes the extension stores and browsers ask for. */
export const ICON_SIZES = [16, 32, 48, 128] as const;

const FROM = [124, 58, 237]; // top-left of the background gradient
const TO = [49, 46, 129]; // bottom-right
const CORNER = 0.22;
const RING = { radius: 0.29, width: 0.075 };
/** Each arrow goes counterclockwise from `start` to `end` (degrees, y up) and ends in a head. */
const ARROWS = [
    { start: 25, end: 145 },
    { start: 205, end: 325 },
];
const HEAD = { length: 0.13, width: 0.2 };
const PLAY: [number, number][] = [
    [0.43, 0.38],
    [0.43, 0.62],
    [0.63, 0.5],
];

type Point = [number, number];
const rad = (deg: number) => (deg * Math.PI) / 180;

/** The arrowhead at the end of an arrow, in image coordinates (y down). */
function head(end: number): [Point, Point, Point] {
    const a = rad(end);
    const [px, py] = [0.5 + RING.radius * Math.cos(a), 0.5 - RING.radius * Math.sin(a)];
    const [tx, ty] = [-Math.sin(a), -Math.cos(a)]; // counterclockwise tangent, y down
    const [nx, ny] = [Math.cos(a), -Math.sin(a)]; // outwards
    const w = HEAD.width / 2;
    return [
        [px + nx * w, py + ny * w],
        [px - nx * w, py - ny * w],
        [px + tx * HEAD.length, py + ty * HEAD.length],
    ];
}

function inTriangle([x, y]: Point, [a, b, c]: [Point, Point, Point]): boolean {
    const side = (p: Point, q: Point) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
    const s = [side(a, b), side(b, c), side(c, a)];
    return s.every((v) => v >= 0) || s.every((v) => v <= 0);
}

function inBackground(x: number, y: number): boolean {
    const dx = Math.max(CORNER - x, 0, x - (1 - CORNER));
    const dy = Math.max(CORNER - y, 0, y - (1 - CORNER));
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 && dx * dx + dy * dy <= CORNER * CORNER;
}

function inForeground(x: number, y: number): boolean {
    if (inTriangle([x, y], PLAY as [Point, Point, Point])) return true;
    if (ARROWS.some(({ end }) => inTriangle([x, y], head(end)))) return true;
    const distance = Math.hypot(x - 0.5, y - 0.5);
    if (Math.abs(distance - RING.radius) > RING.width / 2) return false;
    const angle = (Math.atan2(0.5 - y, x - 0.5) * 180) / Math.PI;
    const deg = (angle + 360) % 360;
    return ARROWS.some(({ start, end }) => deg >= start && deg <= end);
}

/** RGBA pixels of the logo at `size`×`size`, with 4×4 samples per pixel for smooth edges. */
export function iconPixels(size: number): Uint8Array {
    const pixels = new Uint8Array(size * size * 4);
    const n = 4;
    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            let bg = 0;
            let fg = 0;
            for (let sy = 0; sy < n; sy++) {
                for (let sx = 0; sx < n; sx++) {
                    const x = (px + (sx + 0.5) / n) / size;
                    const y = (py + (sy + 0.5) / n) / size;
                    if (!inBackground(x, y)) continue;
                    bg++;
                    if (inForeground(x, y)) fg++;
                }
            }
            const t = (px + py) / (2 * (size - 1) || 1);
            const white = bg ? fg / bg : 0;
            const i = (py * size + px) * 4;
            for (let c = 0; c < 3; c++) {
                const back = FROM[c]! + (TO[c]! - FROM[c]!) * t;
                pixels[i + c] = Math.round(back + (255 - back) * white);
            }
            pixels[i + 3] = Math.round((255 * bg) / (n * n));
        }
    }
    return pixels;
}

function chunk(type: string, data: Buffer): Buffer {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
}

/** The logo as a PNG file (8-bit RGBA). */
export function iconPng(size: number): Buffer {
    const pixels = iconPixels(size);
    const rows = Buffer.alloc(size * (size * 4 + 1));
    for (let y = 0; y < size; y++) {
        // each row starts with filter type 0 (none)
        rows.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header.writeUInt8(8, 8); // bit depth
    header.writeUInt8(6, 9); // RGBA
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(rows, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const hex = (rgb: number[]) => '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('');
const num = (v: number) => String(Math.round(v * 1000) / 10);
const pt = ([x, y]: Point) => `${num(x)},${num(y)}`;

function arcPath(start: number, end: number): string {
    const at = (deg: number): Point => [0.5 + RING.radius * Math.cos(rad(deg)), 0.5 - RING.radius * Math.sin(rad(deg))];
    const r = num(RING.radius);
    return `M${pt(at(start))} A${r},${r} 0 0 0 ${pt(at(end))}`;
}

/** The same logo as SVG, on a 100×100 view box. */
export const ICON_SVG = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
        `<stop offset="0" stop-color="${hex(FROM)}"/><stop offset="1" stop-color="${hex(TO)}"/></linearGradient></defs>`,
    `<rect width="100" height="100" rx="${num(CORNER)}" fill="url(#g)"/>`,
    `<g fill="#fff"><polygon points="${PLAY.map(pt).join(' ')}"/>` +
        ARROWS.map(({ end }) => `<polygon points="${head(end).map(pt).join(' ')}"/>`).join('') +
        '</g>',
    `<g fill="none" stroke="#fff" stroke-width="${num(RING.width)}">` +
        ARROWS.map(({ start, end }) => `<path d="${arcPath(start, end)}"/>`).join('') +
        '</g>',
    '</svg>',
    '',
].join('\n');
