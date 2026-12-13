import test from "node:test";
import assert from "node:assert/strict";
import { validateWorkbookArchive, validateExpandedWorkbook } from "../../lib/imports/workbook-limits.ts";
import { deflateRawSync } from "node:zlib";
import { macroFactorImportRows } from "../../lib/imports/macrofactor-payload.ts";

function archive(compressed: number, expanded: number) {
  const directoryStart = 30 + compressed;
  const bytes = new ArrayBuffer(directoryStart + 46 + 22);
  const d = new DataView(bytes);
  d.setUint32(0, 0x04034b50, true); d.setUint16(8, 8, true);
  d.setUint32(directoryStart, 0x02014b50, true); d.setUint16(directoryStart + 10, 8, true);
  d.setUint32(directoryStart + 20, compressed, true); d.setUint32(directoryStart + 24, expanded, true);
  d.setUint32(directoryStart + 46, 0x06054b50, true); d.setUint16(directoryStart + 56, 1, true); d.setUint32(directoryStart + 58, 46, true);
  d.setUint32(directoryStart + 62, directoryStart, true);
  return bytes;
}
test("workbook limits reject deceptive and compressed-bomb sizes before parsing", () => {
  assert.throws(() => validateWorkbookArchive(new ArrayBuffer(20)));
  assert.throws(() => validateWorkbookArchive(archive(10, 10_000_000)), /safe limits/);
  assert.throws(() => validateWorkbookArchive(archive(10_000_000, 40_000_000)), /safe limits/);
  assert.doesNotThrow(() => validateWorkbookArchive(archive(1000, 5000)));
});
test("declared-small ZIP payloads cannot hide actual large inflation", async () => {
  const compressed = deflateRawSync(Buffer.from("a".repeat(100_000)));
  const bytes = archive(compressed.length, 1000);
  new Uint8Array(bytes, 30, compressed.length).set(compressed);
  await assert.rejects(validateExpandedWorkbook(bytes), /safe sizes/);
});
test("historical nutrition identities preserve identical occurrences and reject malformed data", () => {
  const meal = { log_date: "2026-10-01", meal_name: "Lunch", food_name: "Rice", calories: 200, protein_g: 3, carbs_g: 40, fat_g: 1, serving_size: "bowl" };
  assert.deepEqual(macroFactorImportRows([meal, meal]).map((row) => row._occurrence), [1,2]);
  assert.deepEqual(macroFactorImportRows([meal, meal]), macroFactorImportRows([meal, meal]));
  assert.throws(() => macroFactorImportRows([{ ...meal, log_date: "2026-02-31" }]));
  assert.throws(() => macroFactorImportRows([{ ...meal, calories: Infinity }]));
});
