import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { test } from 'node:test';

import { ApiError } from '../src/errors.js';
import { ValidatedPublicationImage } from '../src/publication-media.js';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function chunk(type: string, data: Buffer): Buffer {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  result.write(type, 4, 'ascii');
  data.copy(result, 8);
  result.writeUInt32BE(
    crc32(result.subarray(4, 8 + data.length)),
    8 + data.length,
  );
  return result;
}
function png({
  width = 2,
  height = 1,
  colour = 6,
  pixels = Buffer.from([0, 180, 40, 60, 255, 180, 40, 60, 255]),
  trailing = Buffer.alloc(0),
  metadata = Buffer.alloc(0),
}: {
  width?: number;
  height?: number;
  colour?: number;
  pixels?: Buffer;
  trailing?: Buffer;
  metadata?: Buffer;
} = {}): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = colour;
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    metadata,
    chunk('IDAT', Buffer.concat([deflateSync(pixels), trailing])),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function rejected(bytes: Buffer): void {
  assert.throws(
    () => ValidatedPublicationImage.parse(bytes),
    (error: unknown) =>
      error instanceof ApiError &&
      error.code === 'invalid_publication_image' &&
      !error.message.includes('PRIVATE'),
  );
}
void test('actual Flutter-transformed synthetic PNG matches the independent server manifest', () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL('./fixtures/publication-client-media.json', import.meta.url),
      'utf8',
    ),
  ) as { base64: string; manifest: Record<string, unknown> };
  const image = ValidatedPublicationImage.parse(
    Buffer.from(fixture.base64, 'base64'),
  );
  assert.deepEqual(image.manifest, fixture.manifest);
  assert(Object.isFrozen(image));
});
void test('exact transformed PNG bytes have independently computed bounded manifest and detached lifetime', () => {
  const input = png(),
    original = Buffer.from(input);
  const image = ValidatedPublicationImage.parse(input);
  input.fill(0);
  image.bytes.fill(0);
  assert.deepEqual(image.bytes, original);
  assert.deepEqual(image.manifest, {
    mime_type: 'image/png',
    width: 2,
    height: 1,
    byte_length: original.length,
    sha256: createHash('sha256').update(original).digest('hex'),
  });
  assert(Object.isFrozen(image.manifest));
});
void test('EXIF/text/private chunks, animation, palettes and trailing container bytes reject', () => {
  for (const type of ['eXIf', 'tEXt', 'iTXt', 'acTL', 'PLTE', 'PRIVATE']) {
    rejected(
      png({ metadata: chunk(type.slice(0, 4), Buffer.from('PRIVATE')) }),
    );
  }
  rejected(Buffer.concat([png(), Buffer.from('PRIVATE')]));
  rejected(png({ colour: 3 }));
});
void test('dimension, byte, decompressed-size, row-filter and checksum limits fail closed', () => {
  rejected(png({ width: 1201 }));
  rejected(png({ height: 0 }));
  rejected(Buffer.alloc(8388609));
  rejected(png({ pixels: Buffer.alloc(100000) }));
  rejected(
    png({ pixels: Buffer.from([5, 180, 40, 60, 255, 180, 40, 60, 255]) }),
  );
  const badCrc = png();
  badCrc[badCrc.length - 1] = 0;
  rejected(badCrc);
  rejected(png().subarray(0, 40));
});
void test('compressed-stream trailing data cannot hide private bytes or another image', () => {
  rejected(png({ trailing: Buffer.from('PRIVATE-EXIF') }));
  rejected(png({ trailing: deflateSync(Buffer.from('PRIVATE')) }));
});
void test('raw chunk type bytes cannot alias permitted names through ASCII masking', () => {
  const bytes = png();
  bytes[12] = 0xc9; // Invalid high-bit I in IHDR, with a valid recalculated CRC.
  bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
  rejected(bytes);
});
