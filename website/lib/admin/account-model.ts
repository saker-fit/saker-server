/**
 * Pure helpers for the /ops account lookup: reading a search box, and turning
 * raw rows into what the pages show. No database access here.
 *
 * The account pages are for support, so they show what is needed to recognise
 * an account and see its state: identity, sign-in, modules, deletion and
 * moderation status, and how much has been logged and when. They do not show
 * what was logged, date of birth, bio or coaching notes.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AccountQuery =
  | { kind: "latest" }
  | { kind: "id"; id: string }
  | { kind: "email"; term: string }
  | { kind: "name"; term: string }
  | { kind: "too_short" };

/** A UUID looks up one account, text with "@" searches emails, anything else searches names and usernames. */
export function parseAccountQuery(raw: unknown): AccountQuery {
  const text = (Array.isArray(raw) ? raw[0] : raw) as unknown;
  const term = typeof text === "string" ? text.trim().slice(0, 120) : "";
  if (!term) return { kind: "latest" };
  if (UUID.test(term)) return { kind: "id", id: term.toLowerCase() };
  if (term.length < 2) return { kind: "too_short" };
  return term.includes("@") ? { kind: "email", term: term.toLowerCase() } : { kind: "name", term };
}

export function isAccountId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** A term as a LIKE pattern that matches it anywhere, with LIKE's own wildcards taken literally. */
export function containsPattern(term: string): string {
  return "%" + term.replace(/[\\%_]/g, (char) => "\\" + char) + "%";
}

export interface AuthUserLike {
  id?: unknown;
  email?: unknown;
  email_confirmed_at?: unknown;
  created_at?: unknown;
  last_sign_in_at?: unknown;
  banned_until?: unknown;
  app_metadata?: unknown;
}

export interface AccountSummary {
  id: string;
  email: string | null;
  emailConfirmed: boolean;
  createdAt: string | null;
  lastSignInAt: string | null;
  displayName: string | null;
  username: string | null;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const instant = (value: unknown) => {
  const raw = text(value);
  return raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw).toISOString() : null;
};

export function summarizeAccount(
  user: AuthUserLike,
  profile?: { display_name?: unknown; username?: unknown } | null,
): AccountSummary | null {
  if (!isAccountId(user.id)) return null;
  return {
    id: user.id,
    email: text(user.email),
    emailConfirmed: instant(user.email_confirmed_at) !== null,
    createdAt: instant(user.created_at),
    lastSignInAt: instant(user.last_sign_in_at),
    displayName: text(profile?.display_name),
    username: text(profile?.username),
  };
}

/** Sign-in methods recorded for the account ("email", "google", …). */
export function signInMethods(user: AuthUserLike): string[] {
  const metadata = user.app_metadata as { providers?: unknown; provider?: unknown } | null | undefined;
  const list = Array.isArray(metadata?.providers) ? metadata.providers : metadata?.provider ? [metadata.provider] : [];
  return [...new Set(list.filter((item): item is string => typeof item === "string" && /^[a-z0-9_-]{1,32}$/i.test(item)))];
}

/** True while a ban set in the auth service is still in force. */
export function isBanned(user: AuthUserLike, now: Date = new Date()): boolean {
  const until = instant(user.banned_until);
  return until !== null && Date.parse(until) > now.getTime();
}

export interface AccountCounts {
  total: number;
  /** How many accounts the counts cover; more may exist when `complete` is false. */
  complete: boolean;
  newLast7Days: number;
  newLast30Days: number;
  signedInLast7Days: number;
  signedInLast30Days: number;
  emailUnconfirmed: number;
}

export function countAccounts(users: readonly AuthUserLike[], complete: boolean, now: Date = new Date()): AccountCounts {
  const within = (value: unknown, days: number) => {
    const stamp = instant(value);
    return stamp !== null && now.getTime() - Date.parse(stamp) <= days * 86_400_000;
  };
  return {
    total: users.length,
    complete,
    newLast7Days: users.filter((user) => within(user.created_at, 7)).length,
    newLast30Days: users.filter((user) => within(user.created_at, 30)).length,
    signedInLast7Days: users.filter((user) => within(user.last_sign_in_at, 7)).length,
    signedInLast30Days: users.filter((user) => within(user.last_sign_in_at, 30)).length,
    emailUnconfirmed: users.filter((user) => instant(user.email_confirmed_at) === null).length,
  };
}

/**
 * The module switches as the app applies them, not as raw columns. A switch
 * that was never stored takes the app's default: the three nutrition switches
 * follow the nutrition module (lib/onboarding/state.ts), social is on, and
 * notifications are on unless turned off (lib/settings/settings-data.ts).
 */
export function effectiveModules(settings: Record<string, unknown>): Array<{ label: string; enabled: boolean }> {
  const flag = (column: string, fallback: boolean) => (typeof settings[column] === "boolean" ? (settings[column] as boolean) : fallback);
  const nutrition = flag("nutrition_module_enabled", true);
  return [
    { label: "Nutrition", enabled: nutrition },
    { label: "Food logging", enabled: flag("food_logging_enabled", nutrition) },
    { label: "Hydration", enabled: flag("hydration_logging_enabled", nutrition) },
    { label: "Fasting", enabled: flag("fasting_enabled", nutrition) },
    { label: "Social", enabled: flag("social_enabled", true) },
    { label: "Notifications", enabled: settings.notifications_enabled !== false },
  ];
}

export interface ActivityLine {
  label: string;
  count: number | null;
  latest: string | null;
}

/** The most recent thing logged across every kind, or null when nothing was. */
export function lastActivity(lines: readonly ActivityLine[]): string | null {
  return lines.reduce<string | null>((latest, line) => (line.latest && (!latest || line.latest > latest) ? line.latest : latest), null);
}

export type DeletionState = "none" | "in_progress" | "failed" | "completed";

/** The state of the newest deletion request; requests are passed newest first. */
export function deletionState(requests: ReadonlyArray<{ status?: unknown }>): DeletionState {
  const status = requests[0]?.status;
  return status === "in_progress" || status === "failed" || status === "completed" ? status : "none";
}
