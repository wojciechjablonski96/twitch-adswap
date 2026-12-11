import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import { zip } from '../scripts/zip.ts';

/** Reads an archive back through its central directory, checking each entry's CRC. */
function unzip(archive: Buffer): Record<string, string> {
    const end = archive.length - 22;
    assert.equal(archive.readUInt32LE(end), 0x06054b50);
    const count = archive.readUInt16LE(end + 10);
    let at = archive.readUInt32LE(end + 16);
    const files: Record<string, string> = {};
    for (let i = 0; i < count; i++) {
        assert.equal(archive.readUInt32LE(at), 0x02014b50);
        const crc = archive.readUInt32LE(at + 16);
        const packedSize = archive.readUInt32LE(at + 20);
        const size = archive.readUInt32LE(at + 24);
        const nameLength = archive.readUInt16LE(at + 28);
        const local = archive.readUInt32LE(at + 42);
        const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8');

        assert.equal(archive.readUInt32LE(local), 0x04034b50);
        assert.equal(archive.readUInt16LE(local + 8), 8); // deflate
        const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
        const data = inflateRawSync(archive.subarray(start, start + packedSize));
        assert.equal(data.length, size);
        assert.equal(crc32(data), crc);
        files[name] = data.toString('utf8');
        at += 46 + nameLength;
    }
    return files;
}

describe('zip', () => {
    test('stores every file, in order, with its content', () => {
        const files = { 'manifest.json': '{"a":1}\n', 'twitch-adswap.js': 'console.log("…");\n'.repeat(500) };
        assert.deepEqual(unzip(zip(files)), files);
        assert.deepEqual(Object.keys(unzip(zip(files))), Object.keys(files));
    });

    test('takes bytes as well as text', () => {
        assert.deepEqual(unzip(zip({ 'a.bin': new Uint8Array([104, 105]) })), { 'a.bin': 'hi' });
    });

    test('gives the same bytes for the same files', () => {
        const files = { 'a.txt': 'same' };
        assert.deepEqual(zip(files), zip(files));
    });

    test('an empty archive is only the end record', () => {
        assert.equal(zip({}).length, 22);
    });
});
