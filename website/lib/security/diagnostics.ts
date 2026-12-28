// Shared browser/server diagnostics. No exception text or request/account data
// enters the event; new operation/outcome labels require an explicit allowlist.
const operations = new Set([
  "settings.mutation", "settings.friend_search", "settings.submit",
  "activities.performance", "activities.health_update", "activities.workout_update", "activities.plan_link",
  "activities.fit_lookup", "activities.fit_link", "activities.fit_decode", "activities.fit_insert",
  "hub.privacy", "admin.query", "admin.reports", "admin.arena", "admin.dashboard", "admin.overview", "admin.passport", "admin.moderation",
  "ops.report_rpc", "ops.social_verify", "admin.federation_reports", "ops.federation_report", "athlete.export", "athlete.export_section",
  "onboarding.save",
  "progression.read",
  "body.read", "body.weight_log", "body.weight_delete", "strength.read", "imports.count",
  "food.day", "food.recent", "food.targets", "food.search", "food.log", "food.copy", "food.update", "food.delete",
  "security.rate_limit",
  "account.data_export", "account.data_export_table", "account.data_export_social", "account.data_export_account",
  "connect_ai.signout_revoke",
]);
const outcomes = new Set([
  "failed", "rpc_missing", "table_missing", "permission_denied", "unauthenticated", "anonymous_unsupported",
  "network_or_env_mismatch", "invalid_query", "blocked_privacy_or_no_results",
  "invalid_response", "incomplete",
]);

export function diagnosticMachineClass(error: unknown): string {
  try {
    const value = error as { status?: unknown; statusCode?: unknown; code?: unknown; name?: unknown } | null;
    const status = value?.status ?? value?.statusCode;
    if (status === 429) return "rate_limited";
    if (status === 0 || (typeof status === "number" && status >= 500 && status <= 599)) return "unavailable";
    if (status === 401 || value?.code === "28000" || value?.code === "PGRST301") return "unauthenticated";
    if (status === 403 || value?.code === "42501") return "permission_denied";
    if (status === 404 || value?.code === "PGRST116") return "not_found";
    if (status === 409 || value?.code === "23505") return "conflict";
    if (status === 400 || value?.code === "22023") return "invalid_input";
    if (value?.code === "PGRST202" || value?.name === "AuthRetryableFetchError") return "unavailable";
    if (value?.name === "AbortError" || value?.name === "TimeoutError") return "timeout";
  } catch { /* A hostile getter is not useful diagnostic authority. */ }
  return "unknown";
}

export function reportDiagnostic(operation: string, outcome = "failed", error?: unknown, level: "error" | "warn" = "error"): void {
  try {
    const event = {
      operation: operations.has(operation) ? operation : "unclassified",
      correlation_id: globalThis.crypto.randomUUID(),
      outcome: outcomes.has(outcome) ? outcome : "failed",
      machine_class: diagnosticMachineClass(error),
    };
    if (level === "warn") console.warn("[saker-diagnostic]", event);
    else console.error("[saker-diagnostic]", event);
  } catch { /* Logging cannot change the operation or expose a fallback exception. */ }
}
