/** What each Connect AI permission means, shared by /connect-ai and the OAuth consent page. */
export const OPTIONAL_PERMISSIONS: { scope: string; label: string; detail: string; write: boolean }[] = [
  { scope: "health:read", label: "Device health", detail: "Steps, sleep, heart rate, HRV and device activities from Health Connect or Apple Health. Read-only.", write: false },
  { scope: "planner:write", label: "Plan and program changes", detail: "Scheduled workouts, Builder plans and programs.", write: true },
  { scope: "workouts:write", label: "Workout log changes", detail: "Logged workouts, routines and custom exercises.", write: true },
  { scope: "nutrition:write", label: "Nutrition changes", detail: "Food log and water entries.", write: true },
  { scope: "weight:write", label: "Weight changes", detail: "Weight entries.", write: true },
  { scope: "recovery:write", label: "Recovery changes", detail: "Recovery and sauna sessions.", write: true },
];
export const PERMISSION_LABELS: Record<string, string> = {
  "profile:read": "profile",
  "workouts:read": "workouts",
  "weight:read": "weight",
  "nutrition:read": "nutrition",
  "planner:read": "plan",
  "recovery:read": "recovery",
  "health:read": "device health",
  "planner:write": "plan changes",
  "workouts:write": "workout changes",
  "nutrition:write": "nutrition changes",
  "weight:write": "weight changes",
  "recovery:write": "recovery changes",
};
/** Always granted together; listed on the consent page as one bundle. */
export const TRAINING_READ_DETAIL =
  "Profile, workouts and routines, Builder plan and programs, nutrition, water, fasting, weight and recovery.";
/**
 * Whether a consent-page opt-in starts checked. Read opt-ins follow the
 * assistant's requested scopes (device health when it asks for none). Writes
 * always start off: a client asking for a write scope is not the athlete
 * turning it on.
 */
export function consentPreset(scope: string, requested: readonly string[]) {
  if (OPTIONAL_PERMISSIONS.find((p) => p.scope === scope)?.write !== false) return false;
  return requested.length ? requested.includes(scope) : scope === "health:read";
}
