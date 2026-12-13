import { createHash } from 'node:crypto';
import { crc32, inflateSync, type ZlibOptions } from 'node:zlib';

import { ApiError } from './errors.js';
import {
  maximumPublicationMediaBytes,
  type PublicationMediaManifest,
} from './publication-review.js';

export class ValidatedPublicationImage {
  readonly #bytes: Buffer;
  public readonly manifest: PublicationMediaManifest;
  private constructor(bytes: Buffer, width: number, height: number) {
    this.#bytes = Buffer.from(bytes);
    this.manifest = Object.freeze({
      mime_type: 'image/png',
      width,
      height,
      byte_length: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    Object.freeze(this);
  }
  public get bytes(): Buffer {
    return Buffer.from(this.#bytes);
  }

  /** Independently validate the narrow transformed asset, not a client MIME or
   * claimed digest. No private Storage URL/name or ancillary metadata survives.
   * Pixel contents still require consent; CRC is not authenticity evidence. */
  public static parse(input: Uint8Array): ValidatedPublicationImage {
    if (
      input.byteLength < 57 ||
      input.byteLength > maximumPublicationMediaBytes
    )
      fail();
    const bytes = Buffer.from(input);
    if (
      !bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      fail();
    let offset = 8,
      chunks = 0,
      width = 0,
      height = 0,
      channels = 0;
    let sawData = false,
      ended = false,
      sawSrgb = false,
      sawSignificantBits = false;
    const compressed: Buffer[] = [];
    while (offset + 12 <= bytes.length) {
      if (++chunks > 1024) fail();
      const length = bytes.readUInt32BE(offset);
      if (length > bytes.length - offset - 12) fail();
      // latin1 preserves high bits: ascii decoding would alias invalid bytes
      // to a permitted chunk name by clearing bit7.
      const type = bytes.toString('latin1', offset + 4, offset + 8);
      const data = bytes.subarray(offset + 8, offset + 8 + length);
      const covered = bytes.subarray(offset + 4, offset + 8 + length);
      if (crc32(covered) !== bytes.readUInt32BE(offset + 8 + length)) fail();
      if (chunks === 1) {
        if (type !== 'IHDR' || length !== 13) fail();
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        if (
          width < 1 ||
          height < 1 ||
          width > 1200 ||
          height > 1200 ||
          data[8] !== 8 ||
          ![2, 6].includes(data[9] ?? -1) ||
          data[10] !== 0 ||
          data[11] !== 0 ||
          data[12] !== 0
        )
          fail();
        channels = data[9] === 6 ? 4 : 3;
      } else if (type === 'sBIT') {
        // Actual Flutter PNG encoding emits this fixed precision annotation.
        if (
          sawData ||
          sawSignificantBits ||
          length !== channels ||
          data.some((value) => value !== 8)
        )
          fail();
        sawSignificantBits = true;
      } else if (type === 'sRGB') {
        if (sawData || sawSrgb || length !== 1 || (data[0] ?? -1) > 3) fail();
        sawSrgb = true;
      } else if (type === 'IDAT') {
        sawData = true;
        compressed.push(data);
      } else if (type === 'IEND') {
        if (!sawData || length !== 0 || offset + 12 !== bytes.length) fail();
        ended = true;
        offset += 12;
        break;
      } else {
        // Reject EXIF/text, animation, palettes, private chunks and extensions.
        fail();
      }
      offset += length + 12;
    }
    if (!ended || offset !== bytes.length) fail();
    const stride = width * channels + 1;
    const expected = stride * height;
    let pixels: Buffer;
    try {
      // Pinned Node >=24.19 adds this option. It prevents hidden trailing data
      // inside otherwise valid IDAT streams; the older type package omits it.
      const options: ZlibOptions & { rejectGarbageAfterEnd: boolean } = {
        maxOutputLength: expected,
        rejectGarbageAfterEnd: true,
      };
      pixels = inflateSync(Buffer.concat(compressed), options);
    } catch {
      fail();
    }
    if (pixels.length !== expected) fail();
    for (let row = 0; row < height; row++) {
      if ((pixels[row * stride] ?? 255) > 4) fail();
    }
    return new ValidatedPublicationImage(bytes, width, height);
  }
}
function fail(): never {
  throw new ApiError(
    400,
    'invalid_publication_image',
    'permanent_request',
    'The publication image is invalid or unsupported.',
  );
}
