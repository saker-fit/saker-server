/**
 * A small ZIP writer for "Download all my data". Entries are stored, not
 * compressed: photos are already compressed, and it needs no library.
 */

const encoder = new TextEncoder();

/** Classic ZIP limits; past them a reader needs ZIP64, which this does not write. */
export const ZIP_MAX_BYTES = 0xffffffff;
export const ZIP_MAX_ENTRIES = 0xffff;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

export function crc32(bytes: Uint8Array, previous = 0): number {
  let value = ~previous >>> 0;
  for (let index = 0; index < bytes.length; index++) value = CRC_TABLE[(value ^ bytes[index]) & 0xff] ^ (value >>> 8);
  return ~value >>> 0;
}

/** MS-DOS time and date, in the reader's local time; the format cannot go below 1980. */
function dosDateTime(date: Date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

export class ZipWriter {
  private parts: BlobPart[] = [];
  private directory: Uint8Array<ArrayBuffer>[] = [];
  private directorySize = 0;
  private offset = 0;

  /** True when an entry of this size still fits, with room for the directory. */
  fits(name: string, size: number) {
    const overhead = 76 + 2 * encoder.encode(name).length;
    return this.directory.length + 1 < ZIP_MAX_ENTRIES && this.offset + size + overhead + this.directorySize + 22 < ZIP_MAX_BYTES;
  }

  /** `data` may be a Blob, which the browser can keep out of memory. */
  async add(name: string, data: Blob, modified: Date) {
    let crc = 0;
    // In slices, so a large file is not read into memory at once.
    for (let start = 0; start < data.size; start += 4 << 20) {
      crc = crc32(new Uint8Array(await data.slice(start, start + (4 << 20)).arrayBuffer()), crc);
    }
    const nameBytes = encoder.encode(name);
    const stamp = dosDateTime(modified);

    const shared = new DataView(new ArrayBuffer(26));
    shared.setUint16(0, 20, true); // version needed
    shared.setUint16(2, 0x0800, true); // the name is UTF-8
    shared.setUint16(4, 0, true); // stored
    shared.setUint16(6, stamp.time, true);
    shared.setUint16(8, stamp.date, true);
    shared.setUint32(10, crc, true);
    shared.setUint32(14, data.size, true);
    shared.setUint32(18, data.size, true);
    shared.setUint16(22, nameBytes.length, true);
    shared.setUint16(24, 0, true); // no extra field
    const sharedBytes = new Uint8Array(shared.buffer);

    const local = new Uint8Array(30 + nameBytes.length);
    local.set([0x50, 0x4b, 0x03, 0x04]);
    local.set(sharedBytes, 4);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    central.set([0x50, 0x4b, 0x01, 0x02, 20, 0]);
    central.set(sharedBytes, 6);
    new DataView(central.buffer).setUint32(42, this.offset, true);
    central.set(nameBytes, 46);

    this.parts.push(local, data);
    this.directory.push(central);
    this.directorySize += central.length;
    this.offset += local.length + data.size;
  }

  finish(): Blob {
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.directory.length, true);
    end.setUint16(10, this.directory.length, true);
    end.setUint32(12, this.directorySize, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.directory, end.buffer], { type: "application/zip" });
  }
}
