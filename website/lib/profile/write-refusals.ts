/**
 * Profile writes the database refuses on purpose, turned into messages a
 * person can act on. The checks themselves live in the database (they apply to
 * the app and the website alike); this only recognises their errors.
 *
 * - Minimum age: SQLSTATE 23514 from the `user_profiles_minimum_age` check.
 * - Prohibited language in a display name or bio: the `_check_vulgarity`
 *   trigger's "Entry contains prohibited language." exception.
 */
export type ProfileWriteRefusal = "minimum_age" | "prohibited_language";

export const PROFILE_REFUSAL_MESSAGES: Record<ProfileWriteRefusal, string> = {
  minimum_age: "Saker is for people 13 and older.",
  prohibited_language: "Your name or bio contains language that isn’t allowed here. Change it and save again.",
};

const read = (error: unknown, key: string): string => {
  if (!error || typeof error !== "object") return "";
  const value = (error as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
};

export function profileWriteRefusal(error: unknown): ProfileWriteRefusal | null {
  const text = `${read(error, "message")} ${read(error, "details")}`;
  if (read(error, "code") === "23514" && /13 years|minimum_age/i.test(text)) return "minimum_age";
  if (/prohibited language/i.test(text)) return "prohibited_language";
  return null;
}

/**
 * The latest calendar date anywhere on Earth right now (UTC+14). The database
 * accepts a date of birth once the person is 13 anywhere, so a form that
 * checks against this date never refuses what the database would accept.
 */
export function latestCalendarDateOnEarth(now: Date = new Date()): string {
  return new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10);
}
