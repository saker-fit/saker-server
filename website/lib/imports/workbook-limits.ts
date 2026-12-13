export const MAX_IMPORT_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_IMPORT_BATCH_BYTES = 100 * 1024 * 1024;
export const MAX_IMPORT_FILES = 20;
export const MAX_IMPORT_ROWS = 250_000;
export const MAX_IMPORT_CELLS = 2_000_000;
export const MAX_EXPANDED_WORKBOOK_BYTES = 64 * 1024 * 1024;

/** Inspect ZIP sizes before a parser can allocate expanded worksheet data. */
export function validateWorkbookArchive(buffer: ArrayBuffer) {
  const data = new DataView(buffer);
  let end = -1;
  for (let i = data.byteLength - 22; i >= Math.max(0, data.byteLength - 65557); i--) {
    if (data.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("Choose a valid .xlsx workbook.");
  const entries = data.getUint16(end + 10, true);
  const directoryBytes = data.getUint32(end + 12, true);
  let offset = data.getUint32(end + 16, true);
  if (data.getUint16(end + 4, true) || data.getUint16(end + 6, true) || entries === 65535 ||
      entries > 1000 || offset + directoryBytes > end) throw new Error("This workbook format or size is not supported. Export it as CSV.");
  let expanded = 0;
  const directoryStart = offset;
  const parts: Array<{ start: number; size: number; expanded: number; method: number }> = [];
  for (let i = 0; i < entries; i++) {
    if (offset + 46 > end || data.getUint32(offset, true) !== 0x02014b50) throw new Error("Invalid workbook archive.");
    const flags = data.getUint16(offset + 8, true);
    const method = data.getUint16(offset + 10, true);
    const compressed = data.getUint32(offset + 20, true);
    const uncompressed = data.getUint32(offset + 24, true);
    if ((flags & 1) || ![0, 8].includes(method) || uncompressed === 0xffffffff ||
        (compressed === 0 && uncompressed > 0) || uncompressed > 32 * 1024 * 1024 ||
        uncompressed > Math.max(1, compressed) * 200) throw new Error("This workbook expands beyond safe limits. Export smaller CSV files.");
    expanded += uncompressed;
    if (expanded > MAX_EXPANDED_WORKBOOK_BYTES) throw new Error("This workbook expands beyond 64 MB. Export smaller CSV files.");
    const local = data.getUint32(offset + 42, true);
    if (local + 30 > directoryStart || data.getUint32(local, true) !== 0x04034b50 ||
        data.getUint16(local + 8, true) !== method || (data.getUint16(local + 6, true) & 1)) throw new Error("Invalid workbook member.");
    const start = local + 30 + data.getUint16(local + 26, true) + data.getUint16(local + 28, true);
    if (start + compressed > directoryStart) throw new Error("Invalid workbook member size.");
    parts.push({ start, size: compressed, expanded: uncompressed, method });
    offset += 46 + data.getUint16(offset + 28, true) + data.getUint16(offset + 30, true) + data.getUint16(offset + 32, true);
  }
  if (offset > end) throw new Error("Invalid workbook directory.");
  return parts;
}

/** Verify actual inflation too; a malicious ZIP can lie about declared sizes. */
export async function validateExpandedWorkbook(buffer: ArrayBuffer): Promise<void> {
  const parts = validateWorkbookArchive(buffer);
  let total = 0;
  for (const part of parts) {
    let expanded = 0;
    const raw = new Blob([new Uint8Array(buffer, part.start, part.size)]).stream();
    const stream = part.method === 0 ? raw : raw.pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        expanded += next.value.byteLength; total += next.value.byteLength;
        if (expanded > part.expanded || total > MAX_EXPANDED_WORKBOOK_BYTES) {
          await reader.cancel(); throw new Error("Workbook data exceeds declared safe sizes.");
        }
      }
    } finally { reader.releaseLock(); }
    if (expanded !== part.expanded) throw new Error("Workbook size metadata does not match its contents.");
  }
}
