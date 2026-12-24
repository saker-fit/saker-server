// A signed-in person's own result at one past powerlifting meet, from OpenPowerlifting.
//
//   {"action": "find", "race_id": "cur-opl-...", "name": "Jane Doe"}
//   {"action": "link", "race_id": "...", "name": "...", "key": "...", "participation_id": "..."}
//
// "find" answers only with rows of exactly that name, at that one meet, and only when the birth
// year does not contradict the account's. "link" reads the row again, so the numbers stored are
// the project's and never the phone's. Nobody's results are kept unless they link them.

import { withCors } from '../_shared/cors.ts';
import { BodyTooLargeError, readBodyText } from '../_shared/body.ts';
import { AccountRateLimiter, type FetchLike } from '../off-text-search/handler.ts';
import { csvRows, lifterRows, mayBe, plainName, publicResult } from './results.ts';

const DATA_URL = 'https://gitlab.com/openpowerlifting/opl-data/-/raw/main';
const TIMEOUT_MS = 8000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const FILE_TTL_MS = 60 * 60 * 1000;
const MAX_FILES = 20;
export const REQUESTS_PER_MINUTE = 20;
const USER_AGENT = 'SakerApp/1.0 (powerlifting results)';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MEET_PATH = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+){1,3}$/;

export interface Meet {
  /** The meet's folder in the project's meet-data. */
  path: string;
  date: string;
}

export interface LinkRequest {
  userId: string;
  participationId: string;
  raceId: string;
  /** SHA-256 of the meet and the lifter's full name: one account per lifter and meet. */
  lifterKey: string;
  squatKg: number;
  benchKg: number;
  deadliftKg: number;
  totalKg: number;
}

export type LinkOutcome = 'linked' | 'taken' | 'wrong_entry';

export interface PowerliftingResultsDeps {
  /** Account id, null when Auth refuses the token. Throws when Auth could not be asked. */
  authenticate(accessToken: string): Promise<string | null>;
  /** A published meet of the catalog that came from the project. */
  meet(raceId: string): Promise<Meet | null>;
  birthYear(userId: string): Promise<number | null>;
  link(request: LinkRequest): Promise<LinkOutcome>;
  fetch?: FetchLike;
  now?: () => number;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function answer(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export function createPowerliftingResultsHandler(deps: PowerliftingResultsDeps) {
  const fetchImpl: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? Date.now;
  const limiter = new AccountRateLimiter(REQUESTS_PER_MINUTE, now);
  const files = new Map<string, { at: number; text: string }>();

  /** A file of the project, or null when it is not there (any more). Throws on an outage. */
  async function projectFile(path: string): Promise<string | null> {
    const known = files.get(path);
    if (known && now() - known.at < FILE_TTL_MS) return known.text;
    const response = await fetchImpl(`${DATA_URL}/${path}`, {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 404) return null;
      throw new Error('source_unavailable');
    }
    const text = await response.text();
    if (text.length > MAX_FILE_BYTES) throw new Error('source_too_large');
    files.delete(path);
    if (files.size >= MAX_FILES) files.delete(files.keys().next().value!);
    files.set(path, { at: now(), text });
    return text;
  }

  return withCors(async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return answer(405, { error: 'method_not_allowed' });

    const token = /^bearer (\S{1,8192})$/i.exec(req.headers.get('Authorization')?.trim() ?? '')?.[1];
    let userId: string | null = null;
    try {
      userId = token ? await deps.authenticate(token) : null;
    } catch (_) {
      return answer(503, { error: 'auth_unavailable' });
    }
    if (!userId) return answer(401, { error: 'unauthorized' });

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(await readBodyText(req, 4 * 1024));
    } catch (error) {
      return error instanceof BodyTooLargeError
        ? answer(413, { error: 'too_large' })
        : answer(400, { error: 'invalid_json' });
    }
    const text = (key: string) => (typeof body?.[key] === 'string' ? (body[key] as string).trim() : '');
    const action = text('action');
    const raceId = text('race_id');
    const name = text('name');
    if ((action !== 'find' && action !== 'link') || !/^cur-opl-[a-z0-9-]{1,112}$/.test(raceId)) {
      return answer(400, { error: 'invalid_request' });
    }
    // A first name alone would list strangers.
    if (name.length > 100 || plainName(name).split(' ').length < 2) {
      return answer(400, { error: 'full_name_needed' });
    }
    if (action === 'link' && !UUID.test(text('participation_id'))) {
      return answer(400, { error: 'invalid_request' });
    }
    if (!limiter.take(userId)) return answer(429, { error: 'rate_limited' });

    try {
      const meet = await deps.meet(raceId);
      if (!meet || !MEET_PATH.test(meet.path)) return answer(404, { error: 'meet_not_found' });
      const [entries, hidden, birthYear] = await Promise.all([
        projectFile(`meet-data/${meet.path}/entries.csv`),
        projectFile('lifter-data/privacy.csv'),
        deps.birthYear(userId),
      ]);
      if (entries === null) return answer(404, { error: 'meet_not_found' });
      // Without the list of people who asked not to be shown, show nobody.
      if (hidden === null) return answer(502, { error: 'source_unavailable' });
      const hiddenNames = new Set(csvRows(hidden).map((row) => row.Name));

      const year = Number(meet.date.slice(0, 4));
      const named = lifterRows(entries, name, year).filter((row) => !hiddenNames.has(row.fullName));
      const rows = named.filter((row) => mayBe(row, birthYear, year));
      if (action === 'find') {
        return answer(200, {
          results: rows.map(publicResult),
          // Same name, other person (or the wrong birth date in Saker).
          birth_year_differs: rows.length === 0 && named.length > 0,
        });
      }

      const row = rows.find((candidate) => candidate.key === text('key'));
      if (!row) return answer(404, { error: 'result_not_found' });
      const outcome = await deps.link({
        userId,
        participationId: text('participation_id'),
        raceId,
        lifterKey: await sha256(`${raceId}|${row.fullName}`),
        squatKg: row.squat_kg,
        benchKg: row.bench_kg,
        deadliftKg: row.deadlift_kg,
        totalKg: row.total_kg,
      });
      if (outcome === 'taken') return answer(409, { error: 'already_linked' });
      if (outcome === 'wrong_entry') return answer(409, { error: 'wrong_entry' });
      return answer(200, { linked: true });
    } catch (_) {
      // What went wrong upstream (host names, SQL) stays here.
      console.log(JSON.stringify({ event: 'powerlifting_results_failed', action }));
      return answer(502, { error: 'source_unavailable' });
    }
  });
}
