/**
 * Reads single entries out of a ZIP archive in the browser without loading the
 * whole archive into memory and without a third-party library.
 *
 * Only the end-of-central-directory record, the central directory and the
 * requested entry are read (via `Blob.slice`), so a multi-gigabyte Strava
 * export costs a few megabytes. Stored (0) and deflate (8) entries are
 * supported; deflate uses the platform `DecompressionStream`. ZIP64 archives
 * whose central directory sits beyond 4 GB are refused with a clear error.
 */

export class ZipReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipReadError";
  }
}

export type ZipEntry = {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_COMMENT = 0xffff;

async function readBytes(blob: Blob, start: number, end: number): Promise<DataView> {
  const buffer = await blob.slice(start, end).arrayBuffer();
  return new DataView(buffer);
}

function decodeName(view: DataView, offset: number, length: number): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, length);
  return new TextDecoder("utf-8").decode(bytes);
}

/** Lists the archive's entries from its central directory. */
export async function listZipEntries(blob: Blob): Promise<ZipEntry[]> {
  const tailStart = Math.max(0, blob.size - (22 + MAX_COMMENT));
  const tail = await readBytes(blob, tailStart, blob.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipReadError("This file is not a ZIP archive.");

  const entryCount = tail.getUint16(eocd + 10, true);
  const directorySize = tail.getUint32(eocd + 12, true);
  const directoryOffset = tail.getUint32(eocd + 16, true);
  if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new ZipReadError(
      "This archive is too large to read in the browser. Unzip it and choose activities.csv instead.",
    );
  }

  const directory = await readBytes(blob, directoryOffset, directoryOffset + directorySize);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < entryCount; i++) {
    if (p + 46 > directory.byteLength || directory.getUint32(p, true) !== CENTRAL_SIGNATURE) {
      throw new ZipReadError("The archive's file list is damaged.");
    }
    const method = directory.getUint16(p + 10, true);
    const compressedSize = directory.getUint32(p + 20, true);
    const uncompressedSize = directory.getUint32(p + 24, true);
    const nameLength = directory.getUint16(p + 28, true);
    const extraLength = directory.getUint16(p + 30, true);
    const commentLength = directory.getUint16(p + 32, true);
    const localHeaderOffset = directory.getUint32(p + 42, true);
    entries.push({
      name: decodeName(directory, p + 46, nameLength),
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Finds an entry by its file name, ignoring folders and letter case. */
export function findZipEntry(entries: ZipEntry[], fileName: string): ZipEntry | null {
  const wanted = fileName.toLowerCase();
  return (
    entries.find((entry) => {
      const base = entry.name.split("/").pop() ?? entry.name;
      return base.toLowerCase() === wanted;
    }) ?? null
  );
}

/** Reads one entry and returns its uncompressed bytes. */
export async function readZipEntry(blob: Blob, entry: ZipEntry, maxBytes: number): Promise<Uint8Array> {
  if (entry.uncompressedSize > maxBytes) {
    throw new ZipReadError(`${entry.name} is larger than Saker can read here.`);
  }
  const header = await readBytes(blob, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  if (header.getUint32(0, true) !== LOCAL_SIGNATURE) {
    throw new ZipReadError("The archive is damaged.");
  }
  const dataStart =
    entry.localHeaderOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const data = blob.slice(dataStart, dataStart + entry.compressedSize);

  if (entry.method === 0) return new Uint8Array(await data.arrayBuffer());
  if (entry.method !== 8) {
    throw new ZipReadError("This archive uses a compression method Saker cannot read.");
  }
  if (typeof DecompressionStream === "undefined") {
    throw new ZipReadError(
      "This browser cannot unzip files. Unzip the export and choose activities.csv instead.",
    );
  }
  const stream = data.stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  if (bytes.byteLength > maxBytes) {
    throw new ZipReadError(`${entry.name} is larger than Saker can read here.`);
  }
  return bytes;
}
