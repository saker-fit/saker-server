import * as XLSX from "xlsx";
import { mergeResults, parseFile } from "../csvParsers";
import { MAX_IMPORT_ROWS, MAX_IMPORT_CELLS, MAX_EXPANDED_WORKBOOK_BYTES, validateExpandedWorkbook } from "../../lib/imports/workbook-limits";
import { findZipEntry, listZipEntries, readZipEntry } from "../../lib/imports/zip-entries";

function decodeCsv(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding, { fatal: true }).decode(buffer);
}

/** The CSV files of an export that arrives as a ZIP, such as MyFitnessPal's. */
async function parseZip(name: string, buffer: ArrayBuffer) {
  const blob = new Blob([buffer]);
  const all = await listZipEntries(blob);
  if (findZipEntry(all, "activities.csv")) {
    throw new Error("This looks like a Strava export. Import it on the Import & export page instead.");
  }
  try {
    await validateExpandedWorkbook(buffer);
  } catch {
    throw new Error("This ZIP is damaged or too large to read safely. Unzip it and choose the CSV files.");
  }
  const entries = all.filter((entry) => /\.csv$/i.test(entry.name) && !/(^|\/)(__MACOSX\/|\.)/.test(entry.name));
  if (entries.length > 50) throw new Error("This ZIP holds too many files. Unzip it and choose the ones to import.");
  const results = [];
  for (const entry of entries) {
    const bytes = await readZipEntry(blob, entry, MAX_EXPANDED_WORKBOOK_BYTES);
    results.push(parseFile(entry.name, decodeCsv(bytes.buffer as ArrayBuffer)));
  }
  return mergeResults(name, results);
}

self.onmessage = async (event: MessageEvent<{ name: string; buffer: ArrayBuffer }>) => {
  try {
    const { name, buffer } = event.data;
    if (/\.zip$/i.test(name)) {
      self.postMessage({ result: await parseZip(name, buffer) });
      return;
    }
    let text: string;
    if (/\.xlsx$/i.test(name)) {
      await validateExpandedWorkbook(buffer);
      const workbook = XLSX.read(buffer, { type: "array", sheets: 0, sheetRows: MAX_IMPORT_ROWS + 1,
        cellFormula: false, cellStyles: false, cellHTML: false, bookVBA: false });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      if (!sheet?.["!ref"]) throw new Error("The workbook has no data.");
      const range = XLSX.utils.decode_range(sheet["!fullref"] ?? sheet["!ref"]);
      const rows = range.e.r - range.s.r + 1;
      const columns = range.e.c - range.s.c + 1;
      if (rows > MAX_IMPORT_ROWS || columns > 256 || rows * columns > MAX_IMPORT_CELLS) {
        throw new Error("This sheet exceeds safe row or cell limits. Split the export into smaller files.");
      }
      text = XLSX.utils.sheet_to_csv(sheet);
    } else {
      text = decodeCsv(buffer);
    }
    if (text.length > MAX_EXPANDED_WORKBOOK_BYTES) throw new Error("Expanded import data is too large.");
    const result = parseFile(name.replace(/\.xlsx$/i, ".csv"), text);
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "This file could not be read." });
  }
};
