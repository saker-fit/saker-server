import "server-only";

import { cache } from "react";

import { isEventInstanceId } from "@/lib/app-links";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { rpcNotInSnapshot } from "@/lib/supabase/typed";

/** The published race behind a link shared from the app. Never the sharer, a result or typed text. */
export interface SharedEvent {
  name: string;
  /** YYYY-MM-DD, the race's own calendar day. */
  date: string;
  place: string | null;
  /** The organizer's or the listing's page. */
  url: string | null;
  source: string;
}

const LOOKUP_TIMEOUT_MS = 4_000;

function text(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, maxLength) : null;
}

function webUrl(value: unknown): string | null {
  const raw = text(value, 2_000);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** RunSignup lets Saker use its listings in the app, not republish them, so a link to one stays general. */
const APP_ONLY_SOURCES = new Set(["runsignup"]);

/** Reads the answer of the database function `shared_event`; null for anything unexpected or not for the web. */
export function parseSharedEvent(value: unknown): SharedEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const name = text(row.name, 300);
  const date = text(row.date, 10);
  if (!name || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return null;
  const source = text(row.source, 40) ?? "";
  if (APP_ONLY_SOURCES.has(source)) return null;
  return { name, date, place: text(row.place, 500), url: webUrl(row.url), source };
}

/**
 * The race a shared link stands for, or null when there is no published race,
 * the database does not have the function yet, or it does not answer in time.
 * The page then shows its general text. One lookup per request. The database
 * answers this only to signed-in people and the server, so visitors without an
 * account are served through the server key; nothing but the parsed race leaves here.
 */
export const loadSharedEvent = cache(async (id: string): Promise<SharedEvent | null> => {
  if (!isEventInstanceId(id)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS);
    });
    const client = createSupabaseAdminClient();
    const answer = await Promise.race([
      rpcNotInSnapshot(client, "shared_event", { p_event_id: id }),
      timeout,
    ]);
    return answer && !answer.error ? parseSharedEvent(answer.data) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
});

/** "Sunday, March 1, 2026": the race's calendar day, whatever the server's time zone. */
export function sharedEventDate(event: Pick<SharedEvent, "date">): string {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${event.date}T00:00:00Z`));
}

// The same names the app shows (listingSourceLabel in lib/models/event_catalog.dart).
const SOURCE_LABELS: Record<string, string> = {
  raceroster: "Race Roster",
  raceentry: "RaceEntry",
  active: "Active.com",
  athlinks: "Athlinks",
  raceplace: "Raceplace",
  eventbrite: "Eventbrite",
  coachsteve: "coach steve",
};

/** What the link to the race's own page says. */
export function racePageLabel(source: string): string {
  const site = SOURCE_LABELS[source];
  return site ? `Race page on ${site}` : "Organizer’s race page";
}

/** The credit line a listing source requires next to its races, or null. */
export function listingSourceCredit(source: string): string | null {
  return source === "coachsteve" ? "Race data by coach steve (getcoachsteve.com/races), CC BY 4.0." : null;
}
