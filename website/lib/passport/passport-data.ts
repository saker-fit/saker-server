/**
 * Read-only Event Passport for the web Performance page. Mirrors the mobile
 * app's "My medals" (lib/screens/race_passport, lib/models/event_catalog.dart):
 * the athlete's own user_event_participations with their event instance,
 * official event and sport type. Logging and editing stay in the app.
 */

export type MedalTier = "short" | "half" | "marathon" | "ultra" | "ride" | "tri";
export type MedalTheme =
  | "thanksgiving"
  | "holiday"
  | "newYear"
  | "veterans"
  | "trail"
  | "cycling"
  | "desert"
  | null;
export type PassportVerification = "verified" | "activity_matched" | "self_reported" | "rejected";

export type PassportEntry = {
  id: string;
  eventName: string;
  date: string | null;
  location: string | null;
  sportKey: string;
  sportLabel: string | null;
  distanceMeters: number | null;
  finishSeconds: number | null;
  place: string | null;
  bib: string | null;
  verification: PassportVerification;
  pinned: boolean;
  pinOrder: number | null;
  linkedActivityId: number | null;
  officialSvgUrl: string | null;
  medal: { tier: MedalTier; theme: MedalTheme; label: string };
};

export type PassportData =
  | { status: "loaded"; entries: PassportEntry[] }
  | { status: "unavailable" };

type Row = Record<string, unknown>;
type PassportClient = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        is: (column: string, value: null) => {
          order: (column: string, options: { ascending: boolean }) => PromiseLike<{ data: unknown; error: unknown }>;
        };
      };
    };
  };
};

const PASSPORT_SELECT =
  "*, event_instance:event_instances!user_event_participations_event_instance_id_fkey(*, official_event:official_events!event_instances_official_event_id_fkey(*), sport_type:sport_types!event_instances_sport_key_fkey(*))";

function record(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : null;
}
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function number(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
}

/** Medal metal by distance, as the app's CollectibleTier.forDistance. */
export function medalTierFor(meters: number | null, sportKey = ""): MedalTier {
  const key = sportKey.toLowerCase();
  if (key.startsWith("cycle")) return "ride";
  if (key.startsWith("tri")) return "tri";
  if (meters == null || meters <= 0 || meters <= 10_700) {
    if (key === "run_half") return "half";
    if (key === "run_marathon") return "marathon";
    if (key === "run_ultra") return "ultra";
    return "short";
  }
  if (meters <= 30_000) return "half";
  if (meters <= 43_000) return "marathon";
  return "ultra";
}

/** Short medal face label, as the app's medalLabelForMeters. */
export function medalLabelFor(meters: number | null, sportKey = ""): string {
  const key = sportKey.toLowerCase();
  if (meters == null || meters <= 0) {
    if (key === "run_5k") return "5K";
    if (key === "run_10k") return "10K";
    if (key === "run_half") return "13.1";
    if (key === "run_marathon") return "26.2";
    if (key === "run_ultra") return "ULTRA";
    if (key === "cycle_century") return "100 MI";
    if (key.startsWith("tri")) return "TRI";
    return "RACE";
  }
  const near = (target: number, tolerance: number) => Math.abs(meters - target) <= tolerance;
  if (near(5000, 120)) return "5K";
  if (near(10000, 200)) return "10K";
  if (near(8000, 150)) return "8K";
  if (near(15000, 250)) return "15K";
  if (near(21097, 250)) return "13.1";
  if (near(42195, 400)) return "26.2";
  if (near(50000, 600)) return "50K";
  if (meters < 1000) return `${Math.round(meters)}M`;
  const miles = meters / 1609.344;
  if (miles >= 10) return `${Math.round(miles)} MI`;
  const tenths = Math.round(miles * 10);
  return `${tenths % 10 === 0 ? tenths / 10 : (tenths / 10).toFixed(1)} MI`;
}

function thanksgivingDate(year: number) {
  const first = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const day = 1 + ((4 - first + 7) % 7) + 21;
  return `${year}-11-${String(day).padStart(2, "0")}`;
}

/** Seasonal medal theme, as the app's themeFor. */
export function medalThemeFor(name: string, date: string | null, sportKey = ""): MedalTheme {
  const value = name.toLowerCase();
  if (/(turkey|gobble|thanksgiving|pilgrim|pie run|drumstick)/.test(value)) return "thanksgiving";
  if (/(jingle|santa|christmas|xmas|holiday|reindeer|\belf\b|elves|grinch|candy cane|sweater|snowman|snowflake|winter)/.test(value))
    return "holiday";
  if (/(new year|resolution|\bnye\b|midnight)/.test(value)) return "newYear";
  if (/(veteran|patriot|hero|freedom|salute|military|memorial)/.test(value)) return "veterans";
  if (sportKey.toLowerCase().startsWith("cycle")) return "cycling";
  if (/(trail|canyon|mountain|summit|ridge|peak)/.test(value)) return "trail";
  if (date && date.length >= 10) {
    const year = Number(date.slice(0, 4));
    const monthDay = date.slice(5, 10);
    if (Number.isFinite(year) && date.slice(0, 10) === thanksgivingDate(year)) return "thanksgiving";
    if (monthDay >= "12-01" && monthDay <= "12-26") return "holiday";
    if (monthDay === "12-31" || monthDay === "01-01") return "newYear";
    if (monthDay === "11-11") return "veterans";
  }
  if (/(desert|sonoran|saguaro|cactus|mesa)/.test(value)) return "desert";
  return null;
}

function verificationFor(row: Row): PassportVerification {
  const status = text(row.verification_status)?.toLowerCase();
  if (status === "verified") return "verified";
  if (status === "rejected") return "rejected";
  if (number(row.linked_activity_id) != null) return "activity_matched";
  return "self_reported";
}

export function normalizePassportRow(raw: unknown): PassportEntry | null {
  const row = record(raw);
  const id = text(row?.id);
  if (!row || !id) return null;
  const instance = record(row.event_instance) ?? record(row.event_instances);
  const official = record(instance?.official_event) ?? record(instance?.official_events);
  const sportType = record(instance?.sport_type) ?? record(instance?.sport_types) ?? record(row.sport_type);
  const metrics = record(row.metrics_payload) ?? {};
  const metadata = record(row.metadata_payload) ?? {};
  const sportKey = text(row.sport_key) ?? text(instance?.sport_key) ?? text(sportType?.key) ?? "";
  const eventName = text(instance?.name) ?? text(official?.name) ?? "Event";
  const date = (text(instance?.date) ?? text(official?.date))?.slice(0, 10) ?? null;
  const distanceMeters =
    number(metrics.distanceMeters) ??
    number(instance?.canonical_distance_meters) ??
    number(official?.canonical_distance_meters);
  const finishSeconds = number(row.official_time_seconds) ?? number(metrics.timeSeconds);
  const place = number(metadata.place) ?? number(metadata.overall_place) ?? number(metrics.place);
  return {
    id,
    eventName,
    date,
    location: text(instance?.location_string) ?? text(official?.location),
    sportKey,
    sportLabel: text(sportType?.display_name),
    distanceMeters: distanceMeters && distanceMeters > 0 ? distanceMeters : null,
    finishSeconds: finishSeconds && finishSeconds > 0 ? finishSeconds : null,
    place: place != null && place > 0 ? String(Math.round(place)) : text(metadata.place),
    bib: text(metadata.bib) ?? text(metadata.bib_number),
    verification: verificationFor(row),
    pinned: row.is_pinned_highlight === true,
    pinOrder: number(row.pin_order),
    linkedActivityId: number(row.linked_activity_id),
    officialSvgUrl: (() => {
      const url = text(official?.official_svg_url);
      return url && url.startsWith("https://") ? url : null;
    })(),
    medal: {
      tier: medalTierFor(distanceMeters, sportKey),
      theme: medalThemeFor(eventName, date, sportKey),
      label: medalLabelFor(distanceMeters, sportKey),
    },
  };
}

export async function loadPassport(client: unknown, userId: string): Promise<PassportData> {
  try {
    const response = await (client as PassportClient)
      .from("user_event_participations")
      .select(PASSPORT_SELECT)
      .eq("user_id", userId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false });
    if (response.error) return { status: "unavailable" };
    const rows = Array.isArray(response.data) ? response.data : [];
    const entries = rows
      .map(normalizePassportRow)
      .filter((entry): entry is PassportEntry => entry != null)
      .sort((left, right) => (right.date ?? "").localeCompare(left.date ?? ""));
    return { status: "loaded", entries };
  } catch {
    return { status: "unavailable" };
  }
}

/** Up to three pinned highlights in the athlete's chosen order. */
export function pinnedMedals(entries: readonly PassportEntry[]) {
  return entries
    .filter((entry) => entry.pinned)
    .sort((left, right) => (left.pinOrder ?? 99) - (right.pinOrder ?? 99))
    .slice(0, 3);
}

/** Personal best and change vs the previous race at the same medal label. */
export function personalBestFor(entry: PassportEntry, entries: readonly PassportEntry[]) {
  // "RACE" means no known distance: those events are not comparable.
  if (entry.finishSeconds == null || entry.medal.label === "RACE")
    return { isPersonalBest: false, previousDeltaSeconds: null as number | null };
  const same = entries.filter(
    (other) => other.medal.label === entry.medal.label && other.finishSeconds != null && other.verification !== "rejected",
  );
  const best = Math.min(...same.map((other) => other.finishSeconds as number));
  const earlier = same
    .filter((other) => (other.date ?? "") < (entry.date ?? "") && other.id !== entry.id)
    .sort((left, right) => (right.date ?? "").localeCompare(left.date ?? ""))[0];
  return {
    isPersonalBest: same.length > 1 && entry.finishSeconds === best,
    previousDeltaSeconds: earlier?.finishSeconds != null ? entry.finishSeconds - earlier.finishSeconds : null,
  };
}
