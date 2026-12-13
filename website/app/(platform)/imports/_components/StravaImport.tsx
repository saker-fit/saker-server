"use client";

import { useState, type ChangeEvent } from "react";

import { importStravaBatchAction } from "@/app/(platform)/imports/strava-actions";
import {
  parseStravaActivitiesCsv,
  STRAVA_BATCH_SIZE,
  stravaDateRange,
  type StravaActivityDraft,
} from "@/lib/imports/strava-activities";
import { findZipEntry, listZipEntries, readZipEntry, ZipReadError } from "@/lib/imports/zip-entries";

const MAX_CSV_BYTES = 64 * 1024 * 1024;

type Ready = { activities: StravaActivityDraft[]; warnings: string[]; skipped: number };
type Progress = { done: number; imported: number; alreadyImported: number; overlapping: number };

async function readActivitiesCsv(file: File): Promise<string> {
  if (file.name.toLowerCase().endsWith(".csv")) {
    if (file.size > MAX_CSV_BYTES) throw new ZipReadError("That file is larger than Saker can read here.");
    return file.text();
  }
  const entries = await listZipEntries(file);
  const entry = findZipEntry(entries, "activities.csv");
  if (!entry) throw new ZipReadError("This ZIP has no activities.csv. Choose the export Strava emailed you.");
  return new TextDecoder("utf-8").decode(await readZipEntry(file, entry, MAX_CSV_BYTES));
}

/**
 * Strava bulk-export import: the ZIP is read in the browser (only its
 * activities.csv), then activity summaries are saved in batches.
 */
export default function StravaImport({ buttonClass }: { buttonClass: string }) {
  const [ready, setReady] = useState<Ready | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [running, setRunning] = useState(false);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    setReady(null);
    setProgress(null);
    setReading(true);
    try {
      const parsed = parseStravaActivitiesCsv(await readActivitiesCsv(file));
      if (parsed.activities.length === 0) {
        setError(parsed.warnings[0] ?? "No activities were found in that file.");
      } else {
        parsed.activities.sort((a, b) => a.startTime.localeCompare(b.startTime));
        setReady({ activities: parsed.activities, warnings: parsed.warnings, skipped: parsed.skipped.length });
      }
    } catch (err) {
      setError(err instanceof ZipReadError ? err.message : "Saker could not read that file.");
    } finally {
      setReading(false);
    }
  }

  async function runImport() {
    if (!ready) return;
    setRunning(true);
    setError(null);
    const totals: Progress = { done: 0, imported: 0, alreadyImported: 0, overlapping: 0 };
    setProgress({ ...totals });
    try {
      for (let i = 0; i < ready.activities.length; i += STRAVA_BATCH_SIZE) {
        const batch = ready.activities.slice(i, i + STRAVA_BATCH_SIZE);
        const result = await importStravaBatchAction(batch);
        if (!result.ok) {
          setError(`${result.message} Activities saved so far are kept; importing again skips them.`);
          break;
        }
        totals.done += batch.length;
        totals.imported += result.imported;
        totals.alreadyImported += result.alreadyImported;
        totals.overlapping += result.overlapping;
        setProgress({ ...totals });
      }
    } catch {
      setError("The import stopped. Activities saved so far are kept; importing again skips them.");
    } finally {
      setRunning(false);
    }
  }

  const range = ready ? stravaDateRange(ready.activities) : null;
  const finished = progress != null && ready != null && progress.done === ready.activities.length;

  return (
    <div className="space-y-3">
      <label className={buttonClass}>
        <input
          type="file"
          accept=".zip,.csv,application/zip,text/csv"
          className="sr-only"
          onChange={choose}
          disabled={reading || running}
        />
        {reading ? "Reading…" : "Choose Strava export"}
      </label>

      {ready && !finished && (
        <div className="space-y-2 text-sm text-zinc-300">
          <p>
            Found {ready.activities.length.toLocaleString()} activities
            {range ? ` from ${range.from} to ${range.to}` : ""}.
            {ready.skipped > 0 ? ` ${ready.skipped.toLocaleString()} rows could not be read and will be left out.` : ""}
          </p>
          {ready.warnings.map((w) => (
            <p key={w} className="text-amber-300">{w}</p>
          ))}
          <button type="button" className={buttonClass} onClick={runImport} disabled={running}>
            {running && progress
              ? `Importing ${progress.done.toLocaleString()} of ${ready.activities.length.toLocaleString()}…`
              : "Import activities"}
          </button>
        </div>
      )}

      {finished && progress && (
        <p className="text-sm text-emerald-300" role="status">
          Imported {progress.imported.toLocaleString()} activities.
          {progress.alreadyImported > 0 ? ` ${progress.alreadyImported.toLocaleString()} were skipped because they were already imported or you deleted them.` : ""}
          {progress.overlapping > 0
            ? ` ${progress.overlapping.toLocaleString()} were already in Saker from your phone or a FIT file and were left out.`
            : ""}
        </p>
      )}

      {error && (
        <p className="text-sm text-rose-300" role="alert">{error}</p>
      )}
    </div>
  );
}
