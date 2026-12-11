import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, test } from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { ICON_SIZES, ICON_SVG, iconPixels, iconPng } from '../scripts/icon.ts';

/** Reads the chunks of a PNG, checking each CRC. */
function chunks(png: Buffer): Map<string, Buffer> {
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const found = new Map<string, Buffer>();
    for (let at = 8; at < png.length;) {
        const length = png.readUInt32BE(at);
        const type = png.subarray(at + 4, at + 8).toString('ascii');
        const data = png.subarray(at + 8, at + 8 + length);
        assert.equal(png.readUInt32BE(at + 8 + length), crc32(png.subarray(at + 4, at + 8 + length)));
        found.set(type, data);
        at += 12 + length;
    }
    return found;
}

const pixel = (pixels: Uint8Array, size: number, x: number, y: number) => [
    ...pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4),
];

describe('icon', () => {
    test('is a valid RGBA PNG at every size, holding the drawn pixels', () => {
        for (const size of ICON_SIZES) {
            const found = chunks(iconPng(size));
            assert.deepEqual([...found.keys()], ['IHDR', 'IDAT', 'IEND']);
            const header = found.get('IHDR')!;
            assert.equal(header.readUInt32BE(0), size);
            assert.equal(header.readUInt32BE(4), size);
            assert.deepEqual([header[8], header[9]], [8, 6]);

            const rows = inflateSync(found.get('IDAT')!);
            const pixels = iconPixels(size);
            for (let y = 0; y < size; y++) {
                const row = rows.subarray(y * (size * 4 + 1), (y + 1) * (size * 4 + 1));
                assert.equal(row[0], 0);
                assert.deepEqual(row.subarray(1), Buffer.from(pixels.subarray(y * size * 4, (y + 1) * size * 4)));
            }
        }
    });

    test('has transparent rounded corners, a white play button and a coloured background', () => {
        const size = 128;
        const pixels = iconPixels(size);
        assert.equal(pixel(pixels, size, 0, 0)[3], 0);
        assert.deepEqual(pixel(pixels, size, 68, 64), [255, 255, 255, 255]); // inside the play button
        const [r, g, b, a] = pixel(pixels, size, 64, 10); // background between the arrows and the edge
        assert.equal(a, 255);
        assert.ok(b! > r! && r! > g!);
    });

    test('assets/logo.svg is the drawing in scripts/icon.ts (rewrite it if the drawing changes)', async () => {
        assert.equal(await readFile(new URL('../assets/logo.svg', import.meta.url), 'utf8'), ICON_SVG);
    });
});
