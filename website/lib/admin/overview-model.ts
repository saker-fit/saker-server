/**
 * Pure parsing for `public.admin_overview()` (app repository migration
 * 20261221110000_admin_console.sql). Counts and switches only. When the shape
 * is not the agreed one, nothing in it is trusted and the caller shows the
 * section as unknown.
 */

export interface AdminOverview {
  checkedAt: string;
  people: { signedIn7d: number; active7d: number; active30d: number };
  pro: { active: number; byStore: Record<string, number>; selfHostedCustomers: number };
  ai: { paused: boolean; todayCostUsd: number; todayRequests: number; monthCostUsd: number; monthRequests: number };
  push: { activeDevices: number };
  uptime: Array<{ target: string; isUp: boolean; since: string | null; lastCheckedAt: string | null; lastHttpStatus: number | null }>;
  federation: { enabled: boolean; clubsEnabled: boolean; remotePeople: number; following: number; followers: number; blockedServers: number };
  medals: { queued: number; failed: number; stuck: number; ready: number };
}

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => !!value && typeof value === "object" && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isInstant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const optInstant = (value: unknown) => (value === null || value === undefined ? null : isInstant(value) ? value : undefined);

/** A bigint arrives as a number or, past 2^53, as text. Either way it must be a whole, non-negative amount. */
function micro(value: unknown): number | null {
  const n = typeof value === "string" && /^\d{1,18}$/.test(value) ? Number(value) : value;
  return isCount(n) ? n : null;
}

export function parseAdminOverview(raw: unknown): AdminOverview | null {
  if (!isObj(raw) || !isInstant(raw.checked_at)) return null;
  const { people, pro, ai, push, uptime, federation, medals } = raw;
  if (!isObj(people) || !isObj(pro) || !isObj(ai) || !isObj(push) || !Array.isArray(uptime) || !isObj(federation) || !isObj(medals)) return null;

  if (![people.signed_in_7d, people.active_7d, people.active_30d].every(isCount)) return null;
  if (!isCount(pro.active) || !isCount(pro.self_hosted_customers) || !isObj(pro.by_store)) return null;
  const byStore: Record<string, number> = {};
  for (const [store, n] of Object.entries(pro.by_store)) {
    if (!isCount(n) || store.length > 40) return null;
    byStore[store] = n;
  }
  const todayMicro = micro(ai.today_cost_micro_usd);
  const monthMicro = micro(ai.month_cost_micro_usd);
  const todayRequests = micro(ai.today_requests);
  const monthRequests = micro(ai.month_requests);
  if (typeof ai.paused !== "boolean" || todayMicro === null || monthMicro === null || todayRequests === null || monthRequests === null) return null;
  if (!isCount(push.active_devices)) return null;

  const lines: AdminOverview["uptime"] = [];
  for (const row of uptime) {
    if (!isObj(row) || typeof row.target !== "string" || row.target.length > 120 || typeof row.is_up !== "boolean") return null;
    const since = optInstant(row.since);
    const lastCheckedAt = optInstant(row.last_checked_at);
    const status = row.last_http_status;
    if (since === undefined || lastCheckedAt === undefined || !(status === null || status === undefined || isCount(status))) return null;
    lines.push({ target: row.target, isUp: row.is_up, since, lastCheckedAt, lastHttpStatus: (status as number | null | undefined) ?? null });
  }

  const f = federation;
  if (typeof f.enabled !== "boolean" || typeof f.clubs_enabled !== "boolean") return null;
  if (![f.remote_people, f.following, f.followers, f.blocked_servers].every(isCount)) return null;
  if (![medals.queued, medals.failed, medals.stuck, medals.ready].every(isCount)) return null;

  return {
    checkedAt: raw.checked_at,
    people: { signedIn7d: people.signed_in_7d as number, active7d: people.active_7d as number, active30d: people.active_30d as number },
    pro: { active: pro.active, byStore, selfHostedCustomers: pro.self_hosted_customers },
    ai: { paused: ai.paused, todayCostUsd: todayMicro / 1_000_000, todayRequests, monthCostUsd: monthMicro / 1_000_000, monthRequests },
    push: { activeDevices: push.active_devices },
    uptime: lines,
    federation: {
      enabled: f.enabled,
      clubsEnabled: f.clubs_enabled,
      remotePeople: f.remote_people as number,
      following: f.following as number,
      followers: f.followers as number,
      blockedServers: f.blocked_servers as number,
    },
    medals: { queued: medals.queued as number, failed: medals.failed as number, stuck: medals.stuck as number, ready: medals.ready as number },
  };
}

/** "$0.03", "$12.40", "$1,204". Cents only while they matter. */
export function formatUsd(amount: number): string {
  if (amount >= 1000) return "$" + Math.round(amount).toLocaleString("en-US");
  return "$" + amount.toFixed(2);
}

export interface AttentionItem {
  key: string;
  count: number | null;
  /** What it is, in the singular and plural. */
  one: string;
  many: string;
  href: string;
  /** The next step, said plainly. */
  action: string;
}

/** Only items that need someone. A count that could not be read is kept: unknown is not "all clear". */
export function itemsNeedingAttention(items: AttentionItem[]): AttentionItem[] {
  return items.filter((item) => item.count === null || item.count > 0);
}
