/**
 * Pure rules for the support actions on an /ops account page: which action is
 * allowed for an account in a given state, and what counts as a valid reason.
 * The page uses these to decide what to show; the server action applies the
 * same rules again to freshly read state before doing anything.
 */

export const SUPPORT_ACTIONS = ["send_password_reset", "resend_confirmation", "revoke_sessions", "retry_deletion", "suspend_social", "restore_social"] as const;
export type SupportAction = (typeof SUPPORT_ACTIONS)[number];

export function isSupportAction(value: unknown): value is SupportAction {
  return (SUPPORT_ACTIONS as readonly unknown[]).includes(value);
}

export const REASON_MIN_LENGTH = 10;
export const REASON_MAX_LENGTH = 500;
/** What an admin types to confirm an action that cannot be undone. */
export const DELETION_CONFIRM_WORD = "DELETE";
/**
 * A deletion still "in progress" this long after it was last touched is
 * treated as stuck and may be retried. The database itself lets a retry
 * proceed after 15 minutes without an update (begin_account_deletion_request);
 * this is deliberately longer, because a deletion with many stored files can
 * take a while and an admin retry racing a slow first run is worse than a wait.
 */
export const DELETION_STALLED_MINUTES = 60;

/** Why an admin is doing this: required, stored with the action in the audit log. */
export function parseReason(raw: unknown): string | null {
  const text = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  return text.length >= REASON_MIN_LENGTH && text.length <= REASON_MAX_LENGTH ? text : null;
}

/** The state of an account, as far as the rules need it. `null` means "could not be read". */
export interface SupportState {
  exists: boolean;
  isSelf: boolean;
  hasEmail: boolean;
  emailConfirmed: boolean;
  /** Newest deletion request, or null when there is none. `undefined` when requests could not be read. */
  deletion: DeletionSnapshot | null | undefined;
  /** Whether social features are suspended; `undefined` when moderation could not be read. */
  suspended: boolean | undefined;
}

export interface Availability {
  allowed: boolean;
  /** Why not, in words for the admin; null when allowed. */
  why: string | null;
}

/**
 * The newest deletion request as the rules see it. `removalStarted` is the
 * database fence (`private.saker_deletion_removal_started`): whether this
 * request may already have removed data. Missing means "not known" and is
 * treated as not started, so nothing irreversible is offered on a guess.
 */
export interface DeletionSnapshot {
  status: string;
  lastTouchedAt: string;
  removalStarted?: boolean;
  /** The stage a failed request stopped at, from its result summary. */
  failedStage?: string | null;
}

/** Stages that fail before anything is removed (the database fence's own list). */
const PRE_REMOVAL_STAGES = new Set(["begin_request", "delete_billing_customer", "retire_ai_connections", "record_removal_start", "restart_request"]);

/**
 * Mirrors `private.saker_deletion_removal_started(status, result_summary)`:
 * true when the request may have removed data, so the account is locked and
 * only finishing the deletion makes it whole again.
 */
export function deletionRemovalStarted(status: string, summary: unknown): boolean {
  const s = summary && typeof summary === "object" && !Array.isArray(summary) ? (summary as Record<string, unknown>) : {};
  const flag = (key: string) => s[key] === true || s[key] === "true";
  if (flag("data_removal_ever_started") || flag("data_removal_started")) return true;
  if (["storage", "database", "auth", "data_deletion_verified"].some((key) => Object.hasOwn(s, key))) return true;
  if (status === "failed") {
    const stage = typeof s.failed_stage === "string" ? s.failed_stage : "";
    return !PRE_REMOVAL_STAGES.has(stage);
  }
  return false;
}

export function deletionFailedStage(summary: unknown): string | null {
  const stage = summary && typeof summary === "object" ? (summary as Record<string, unknown>).failed_stage : null;
  return typeof stage === "string" && stage ? stage : null;
}

/**
 * Whether a deletion is under way, so the account's other actions wait. Once
 * data removal started, a running or failed request counts. Before that, only
 * a live running request counts: one that failed, or stalled past the retry
 * window, before anything was removed left a working account that the person
 * may still be using (OP-AU-03).
 */
export function deletionUnderWay(deletion: SupportState["deletion"], now: Date = new Date()): boolean {
  if (!deletion) return false;
  if (deletion.removalStarted === true) return deletion.status === "in_progress" || deletion.status === "failed";
  // Running and not yet removing: it counts while it is live, not once it has
  // stalled past the retry window with the account still intact.
  return deletion.status === "in_progress" && !stalled(deletion, now);
}

function stalled(deletion: DeletionSnapshot, now: Date): boolean {
  // Its last update, not when it was first asked for: a retry that began a minute ago is not stuck.
  const since = Date.parse(deletion.lastTouchedAt);
  return Number.isFinite(since) && now.getTime() - since > DELETION_STALLED_MINUTES * 60_000;
}

const yes: Availability = { allowed: true, why: null };
const no = (why: string): Availability => ({ allowed: false, why });

/**
 * An admin may finish a deletion only once its data removal has started
 * (OP-AU-03): the account is then locked and half-removed, and finishing is
 * the only way to make it whole. A request that failed or stalled before
 * removal left a working account; only the person can start it again.
 */
export function deletionIsRetryable(deletion: SupportState["deletion"], now: Date = new Date()): boolean {
  if (!deletion || deletion.removalStarted !== true) return false;
  if (deletion.status === "failed") return true;
  return deletion.status === "in_progress" && stalled(deletion, now);
}

function retryRefusal(deletion: DeletionSnapshot | null, now: Date): string {
  if (deletion?.status === "failed" && deletion.removalStarted !== true) {
    const stage = deletion.failedStage ? ` (it stopped at "${deletion.failedStage}")` : "";
    return `This deletion failed before any data was removed${stage}, so the account still works. Only the person can start it again.`;
  }
  if (deletion?.status === "in_progress") {
    return stalled(deletion, now) && deletion.removalStarted !== true
      ? "This deletion stopped before any data was removed. Only the person can start it again."
      : "A deletion is running. It can be retried if an hour passes without progress.";
  }
  return "There is no failed deletion to retry. A deletion is only ever started by the person themselves.";
}

export function supportAvailability(state: SupportState, now: Date = new Date()): Record<SupportAction, Availability> {
  // While a deletion is under way the person has asked to leave; nothing else should be sent or changed.
  const deleting = deletionUnderWay(state.deletion, now);
  // Not knowing whether a deletion is under way counts as "it might be": the guard fails closed.
  const account = (rule: () => Availability): Availability =>
    !state.exists
      ? no("The account no longer exists.")
      : state.deletion === undefined
        ? no("Deletion requests could not be read, so it is not known whether a deletion is under way.")
        : deleting
          ? no("A deletion is under way for this account.")
          : rule();

  return {
    send_password_reset: account(() => (state.hasEmail ? yes : no("The account has no email address."))),
    // For a lost phone or a shared computer. Not on your own account: it would sign you out of /ops mid-task.
    revoke_sessions: account(() => (state.isSelf ? no("This is your own account. Sign out from your own devices instead.") : yes)),
    resend_confirmation: account(() =>
      !state.hasEmail ? no("The account has no email address.") : state.emailConfirmed ? no("The email is already confirmed.") : yes),
    retry_deletion:
      state.deletion === undefined
        ? no("Deletion requests could not be read.")
        : state.isSelf
          ? no("This is your own account. Use the normal account-deletion page.")
          : deletionIsRetryable(state.deletion, now)
            ? yes
            : no(retryRefusal(state.deletion, now)),
    suspend_social: account(() =>
      state.suspended === undefined ? no("Moderation status could not be read.") : state.suspended ? no("Social features are already suspended.") : yes),
    restore_social: account(() =>
      state.suspended === undefined ? no("Moderation status could not be read.") : state.suspended ? yes : no("Social features are not suspended.")),
  };
}

/** A deletion run counts as done only when the backend says the data and the sign-in are verifiably gone. */
export function deletionVerified(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const value = result as Record<string, unknown>;
  if (typeof value.error === "string" && value.error) return false;
  return (value.status === "completed" || value.status === "deleted_receipt_pending") && value.deleted !== false && value.deletion_verified !== false;
}
