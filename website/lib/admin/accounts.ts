import "server-only";

import { reportDiagnostic } from "@/lib/security/diagnostics";
import { fromTableByName, type TableName } from "@/lib/supabase/typed";
import { loadAccountAiConnections, type AdminAiConnections } from "./ai-connections";
import { deletionFailedStage, deletionRemovalStarted } from "./support-rules";

import {
  containsPattern,
  countAccounts,
  deletionState,
  effectiveModules,
  isAccountId,
  isBanned,
  lastActivity,
  signInMethods,
  summarizeAccount,
  type AccountCounts,
  type AccountQuery,
  type AccountSummary,
  type ActivityLine,
  type AuthUserLike,
  type DeletionState,
} from "./account-model";
import { createGuardedAdminClient, recordAdminRead } from "./client";

const RESULT_LIMIT = 25;
const PAGE_SIZE = 200;
/** Email search reads the account list page by page; this bounds it. */
const MAX_PAGES = 5;

type AdminClient = Awaited<ReturnType<typeof createGuardedAdminClient>>;
type ProfileRow = { id: string; display_name?: string | null; username?: string | null };

async function profilesFor(supabase: AdminClient, ids: string[]): Promise<Map<string, ProfileRow>> {
  if (!ids.length) return new Map();
  const { data, error } = await supabase.from("user_profiles").select("id, display_name, username").in("id", ids);
  if (error) {
    reportDiagnostic("admin.query", "failed", error);
    return new Map();
  }
  return new Map(((data ?? []) as ProfileRow[]).map((row) => [row.id, row]));
}

async function listPage(supabase: AdminClient, page: number, perPage: number): Promise<AuthUserLike[]> {
  const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
  if (error) {
    reportDiagnostic("admin.query", "failed", error);
    throw new Error("Accounts could not be loaded. Please try again.");
  }
  return (data?.users ?? []) as AuthUserLike[];
}

async function userById(supabase: AdminClient, id: string): Promise<AuthUserLike | null> {
  const { data, error } = await supabase.auth.admin.getUserById(id);
  if (error) {
    // "Not found" is an answer, not a failure.
    if ((error as { status?: number }).status === 404) return null;
    reportDiagnostic("admin.query", "failed", error);
    throw new Error("The account could not be loaded. Please try again.");
  }
  return (data?.user ?? null) as AuthUserLike | null;
}

/**
 * Accounts whose email contains the text, from the backend's service-role
 * search (every account, newest first, at most 20). Null when that function
 * is not on this database yet, so the caller falls back to reading the list.
 */
async function emailSearch(supabase: AdminClient, term: string): Promise<string[] | null> {
  if (term.length < 3) return null;
  const { data, error } = await supabase.rpc("admin_find_accounts_by_email", { p_fragment: term });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") return null;
    reportDiagnostic("admin.query", "failed", error);
    throw new Error("Accounts could not be searched. Please try again.");
  }
  const items = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) {
    reportDiagnostic("admin.query", "invalid_email_search", null);
    throw new Error("Accounts could not be searched. Please try again.");
  }
  return items.map((item) => (item as { id?: unknown })?.id).filter(isAccountId);
}

/** The backend's email search returns at most this many. */
const EMAIL_SEARCH_LIMIT = 20;

export interface AccountSearchResult {
  query: AccountQuery;
  accounts: AccountSummary[];
  /** True when more accounts may match than were looked at or shown. */
  partial: boolean;
  /** For an email search: "all" accounts were searched in the database, or only the "newest" were read. */
  emailScope?: "all" | "newest";
  counts: AccountCounts | null;
}

/**
 * Find accounts. An ID looks up one account; text with "@" matches email
 * addresses; other text matches display names and usernames; nothing lists the
 * newest accounts. Each call is written to the audit log first.
 */
export async function searchAccounts(query: AccountQuery): Promise<AccountSearchResult> {
  if (query.kind === "too_short") return { query, accounts: [], partial: false, counts: null };
  const supabase = await createGuardedAdminClient();

  let users: AuthUserLike[] = [];
  let partial = false;
  let counts: AccountCounts | null = null;
  const emailIds = query.kind === "email" ? await emailSearch(supabase, query.term) : null;

  if (query.kind === "id") {
    const user = await userById(supabase, query.id);
    users = user ? [user] : [];
  } else if (query.kind === "latest") {
    // The first page doubles as the numbers at the top of the page.
    const page = await listPage(supabase, 1, PAGE_SIZE);
    counts = countAccounts(page, page.length < PAGE_SIZE);
    users = page.slice(0, RESULT_LIMIT);
    partial = page.length > RESULT_LIMIT;
  } else if (emailIds !== null) {
    // Searched in the database across every account; the full records are then read one by one.
    const found = await Promise.all(emailIds.map((id) => userById(supabase, id)));
    users = found.filter((user): user is AuthUserLike => user !== null);
    partial = emailIds.length >= EMAIL_SEARCH_LIMIT;
  } else if (query.kind === "email") {
    // Without the database search: the list is read and matched here, newest accounts only.
    for (let page = 1; page <= MAX_PAGES; page++) {
      const rows = await listPage(supabase, page, PAGE_SIZE);
      users.push(...rows.filter((user) => typeof user.email === "string" && user.email.toLowerCase().includes(query.term)));
      if (rows.length < PAGE_SIZE) break;
      if (page === MAX_PAGES) partial = true;
    }
    if (users.length > RESULT_LIMIT) partial = true;
    users = users.slice(0, RESULT_LIMIT);
  } else {
    const pattern = containsPattern(query.term);
    const [byUsername, byName] = await Promise.all([
      supabase.from("user_profiles").select("id").ilike("username", pattern).order("id", { ascending: true }).limit(RESULT_LIMIT + 1),
      supabase.from("user_profiles").select("id").ilike("display_name", pattern).order("id", { ascending: true }).limit(RESULT_LIMIT + 1),
    ]);
    if (byUsername.error || byName.error) {
      reportDiagnostic("admin.query", "failed", byUsername.error ?? byName.error);
      throw new Error("Accounts could not be searched. Please try again.");
    }
    const ids = [...new Set([...(byUsername.data ?? []), ...(byName.data ?? [])].map((row) => (row as { id: string }).id))].filter(isAccountId);
    partial = ids.length > RESULT_LIMIT;
    const found = await Promise.all(ids.slice(0, RESULT_LIMIT).map((id) => userById(supabase, id)));
    users = found.filter((user): user is AuthUserLike => user !== null);
  }

  // The search text is not stored: an email address typed here is personal data.
  await recordAdminRead({
    action: "search_accounts",
    targetTable: "auth.users",
    targetId: query.kind === "id" ? query.id : "search",
    payload: { search_kind: query.kind, results: users.length },
  });

  const profiles = await profilesFor(supabase, users.map((user) => user.id).filter(isAccountId));
  const accounts = users
    .map((user) => summarizeAccount(user, isAccountId(user.id) ? profiles.get(user.id) : null))
    .filter((account): account is AccountSummary => account !== null);
  return { query, accounts, partial, counts, ...(query.kind === "email" ? { emailScope: emailIds !== null ? "all" : "newest" } : {}) };
}

export type AccountSection = "profile" | "modules" | "roles" | "moderation" | "deletion" | "emailProof" | "audit";

export interface AccountDetail {
  id: string;
  /** Parts that failed to load. A part that loaded and found nothing is not listed here. */
  unavailable: AccountSection[];
  /** False when no such account exists now; deletion requests may still be on record. */
  exists: boolean;
  summary: AccountSummary | null;
  signInMethods: string[];
  banned: boolean;
  emailProven: boolean | null;
  profile: {
    isPublic: boolean | null;
    timezone: string | null;
    language: string | null;
    unitSystem: string | null;
    onboardingCompletedAt: string | null;
  } | null;
  modules: Array<{ label: string; enabled: boolean }> | null;
  roles: string[] | null;
  moderation: { suspended: boolean; reason: string | null; since: string | null } | null;
  deletion: { state: DeletionState; requests: Array<{ id: string; status: string; requestedVia: string; createdAt: string; updatedAt: string; completedAt: string | null; attempts: number; failureReason: string | null; removalStarted: boolean; failedStage: string | null }> } | null;
  activity: ActivityLine[];
  lastActivityAt: string | null;
  audit: Array<{ id: string; action: string; adminUserId: string; createdAt: string }> | null;
  aiConnections: AdminAiConnections;
}

const ACTIVITY_SOURCES: Array<{ label: string; table: TableName; time: string }> = [
  { label: "Workouts logged", table: "workouts", time: "logged_at" },
  { label: "Health activities", table: "health_activities", time: "start_time" },
  { label: "Food entries", table: "food_logs", time: "logged_at" },
  { label: "Weigh-ins", table: "weight_logs", time: "logged_at" },
  { label: "Planned workouts", table: "planned_workouts", time: "created_at" },
];

const MODULE_COLUMNS =
  "nutrition_module_enabled, food_logging_enabled, hydration_logging_enabled, fasting_enabled, social_enabled, notifications_enabled";

/**
 * One read that may fail on its own. A failure is recorded in `failed` and the
 * part shows as unavailable instead of failing the page; "loaded, nothing
 * there" stays a plain null, so the two are never confused.
 */
async function section<T>(
  name: AccountSection,
  failed: AccountSection[],
  read: () => PromiseLike<{ data: T | null; error: unknown }>,
): Promise<T | null> {
  try {
    const { data, error } = await read();
    if (error) throw error;
    return data;
  } catch (error) {
    reportDiagnostic("admin.query", "failed", error);
    failed.push(name);
    return null;
  }
}

/** Everything the account page shows about one account. The view is written to the audit log first. */
export async function loadAccount(id: string): Promise<AccountDetail> {
  const supabase = await createGuardedAdminClient();
  await recordAdminRead({ action: "view_account", targetTable: "auth.users", targetId: id });
  const unavailable: AccountSection[] = [];

  const [user, profile, settings, roles, moderation, deletions, proven, audit, aiConnections, ...activityRows] = await Promise.all([
    userById(supabase, id),
    section<Record<string, any>>("profile", unavailable, () =>
      supabase.from("user_profiles").select("id, display_name, username, is_public, timezone, language, unit_system, onboarding_completed_at").eq("id", id).maybeSingle()),
    section<Record<string, any>>("modules", unavailable, () =>
      supabase.from("user_settings").select(MODULE_COLUMNS).eq("user_id", id).maybeSingle()),
    section<Array<{ role: string }>>("roles", unavailable, () => supabase.from("user_roles").select("role").eq("user_id", id)),
    section<Record<string, any>>("moderation", unavailable, () =>
      supabase.from("social_account_moderation").select("is_suspended, suspension_reason, suspended_at").eq("user_id", id).maybeSingle()),
    section<Array<Record<string, any>>>("deletion", unavailable, () =>
      supabase.from("account_deletion_requests").select("id, status, requested_via, created_at, updated_at, completed_at, attempt_count, failure_reason, result_summary").eq("user_id", id).order("created_at", { ascending: false }).limit(5)),
    section<boolean>("emailProof", unavailable, () => supabase.rpc("saker_email_ownership_check", { p_user: id })),
    section<Array<Record<string, any>>>("audit", unavailable, () =>
      supabase.from("admin_audit_logs").select("id, action, admin_user_id, created_at").eq("target_id", id).order("created_at", { ascending: false }).limit(10)),
    loadAccountAiConnections(supabase, id),
    ...ACTIVITY_SOURCES.map(async ({ label, table, time }): Promise<ActivityLine> => {
      try {
        const { data, count, error } = await fromTableByName(supabase, table).select(time, { count: "exact" }).eq("user_id", id).order(time, { ascending: false }).limit(1);
        if (error) throw error;
        const latest = (data?.[0] as unknown as Record<string, unknown> | undefined)?.[time];
        return { label, count: count ?? 0, latest: typeof latest === "string" ? latest : null };
      } catch (error) {
        reportDiagnostic("admin.query", "failed", error);
        return { label, count: null, latest: null };
      }
    }),
  ]);

  return {
    id,
    unavailable,
    exists: user !== null,
    summary: user ? summarizeAccount(user, profile) : null,
    signInMethods: user ? signInMethods(user) : [],
    banned: user ? isBanned(user) : false,
    emailProven: typeof proven === "boolean" ? proven : null,
    profile: profile
      ? {
          isPublic: typeof profile.is_public === "boolean" ? profile.is_public : null,
          timezone: profile.timezone ?? null,
          language: profile.language ?? null,
          unitSystem: profile.unit_system ?? null,
          onboardingCompletedAt: profile.onboarding_completed_at ?? null,
        }
      : null,
    modules: settings ? effectiveModules(settings) : null,
    roles: roles ? roles.map((row) => row.role).filter((role) => typeof role === "string") : null,
    moderation: moderation
      ? { suspended: moderation.is_suspended === true, reason: moderation.suspension_reason ?? null, since: moderation.suspended_at ?? null }
      : null,
    deletion: deletions
      ? {
          state: deletionState(deletions),
          requests: deletions.map((row) => ({
            id: String(row.id),
            status: String(row.status),
            requestedVia: String(row.requested_via ?? ""),
            createdAt: String(row.created_at),
            updatedAt: String(row.updated_at ?? row.created_at),
            completedAt: row.completed_at ?? null,
            attempts: Number(row.attempt_count ?? 1),
            failureReason: row.failure_reason ?? null,
            removalStarted: deletionRemovalStarted(String(row.status), row.result_summary),
            failedStage: deletionFailedStage(row.result_summary),
          })),
        }
      : null,
    activity: activityRows,
    lastActivityAt: lastActivity(activityRows),
    audit: audit
      ? audit.map((row) => ({ id: String(row.id), action: String(row.action), adminUserId: String(row.admin_user_id), createdAt: String(row.created_at) }))
      : null,
    aiConnections,
  };
}
