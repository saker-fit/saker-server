// Reads one meet's entries.csv from the OpenPowerlifting project (public domain) and keeps only
// the rows of one lifter. https://gitlab.com/openpowerlifting/opl-data/-/blob/main/docs/data-readme.md

const LBS_PER_KG = 2.2046226218;

/** What the app gets. No body weight, age, birth date or anyone else's row. */
export interface MeetResult {
  /** Names this row within the meet; sent back to link it. */
  key: string;
  name: string;
  event: string;
  equipment: string;
  divisions: string[];
  weight_class: string;
  place: string;
  squat_kg: number;
  bench_kg: number;
  deadlift_kg: number;
  total_kg: number;
}

export interface LifterRow extends MeetResult {
  /** The name in full, with the project's #2 for the second person of that name. */
  fullName: string;
  /** Birth years the row allows; empty when it says nothing. Never leaves the server. */
  birthYears: number[];
}

/** Lower case, no accents or punctuation, single spaces, without the project's "#2". */
export function plainName(name: string): string {
  return name.replace(/\s*#\d+\s*$/, '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’.`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Rows of a project CSV. Quotes and commas inside a field are not allowed there. */
export function csvRows(text: string): Record<string, string>[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line !== '');
  const head = (lines.shift() ?? '').split(',');
  return lines.map((line) => {
    const values = line.split(',');
    return Object.fromEntries(head.map((key, i) => [key, (values[i] ?? '').trim()]));
  });
}

function lift(row: Record<string, string>, column: string): number {
  const kg = Number(row[`${column}Kg`] || NaN);
  const value = Number.isFinite(kg) ? kg : Number(row[`${column}Lbs`] || NaN) / LBS_PER_KG;
  // A negative number is a failed attempt.
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : 0;
}

/** The best lift: its own column, else the best of three good attempts. */
function best(row: Record<string, string>, name: string): number {
  return lift(row, `Best3${name}`) || Math.max(...[1, 2, 3].map((n) => lift(row, `${name}${n}`)));
}

function birthYears(row: Record<string, string>, meetYear: number): number[] {
  const year = Number((row.BirthDate || row.BirthYear || '').slice(0, 4));
  if (year > 1900) return [year];
  const age = Number(row.Age || NaN);
  // "23.5" means the lifter turns 24 that year; "23" can be either side of the birthday.
  if (!Number.isFinite(age) || age <= 0) return [];
  return age % 1 ? [meetYear - Math.ceil(age)] : [meetYear - age - 1, meetYear - age];
}

/**
 * The lifter's own rows, one per event and equipment, best total first. Entering several divisions
 * repeats the same lifts. Disqualified, no-show and result-less rows are left out.
 */
export function lifterRows(text: string, name: string, meetYear: number): LifterRow[] {
  const wanted = plainName(name);
  const found = new Map<string, LifterRow>();
  if (!wanted) return [];
  for (const row of csvRows(text)) {
    if (!row.Name || plainName(row.Name) !== wanted) continue;
    if (!/^(\d+|G)$/.test(row.Place)) continue;
    const squat = best(row, 'Squat');
    const bench = best(row, 'Bench');
    const deadlift = best(row, 'Deadlift');
    const total = lift(row, 'Total') || Math.round((squat + bench + deadlift) * 100) / 100;
    if (total <= 0) continue;
    const key = [row.Name, row.Event, row.Equipment].join('|');
    const known = found.get(key);
    if (known) {
      if (row.Division && !known.divisions.includes(row.Division)) known.divisions.push(row.Division);
      if (known.birthYears.length === 0) known.birthYears = birthYears(row, meetYear);
      continue;
    }
    found.set(key, {
      key,
      fullName: row.Name,
      name: row.Name.replace(/\s*#\d+$/, ''),
      event: row.Event ?? '',
      equipment: row.Equipment ?? '',
      divisions: row.Division ? [row.Division] : [],
      weight_class: row.WeightClassKg ?? '',
      place: row.Place,
      squat_kg: squat,
      bench_kg: bench,
      deadlift_kg: deadlift,
      total_kg: total,
      birthYears: birthYears(row, meetYear),
    });
  }
  return [...found.values()].sort((a, b) => b.total_kg - a.total_kg);
}

/**
 * Whether a row can be the account's: a different birth year is another person of the same name.
 * Someone who was under 18 at the meet is shown only to an account whose birth year matches.
 */
export function mayBe(row: LifterRow, accountBirthYear: number | null, meetYear: number): boolean {
  if (row.birthYears.length === 0) return true;
  if (accountBirthYear !== null) return row.birthYears.includes(accountBirthYear);
  return meetYear - Math.max(...row.birthYears) > 18;
}

export function publicResult({ fullName: _, birthYears: __, ...result }: LifterRow): MeetResult {
  return result;
}
