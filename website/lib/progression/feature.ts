/**
 * Emergency switch for the Progression page and its navigation entry. The page
 * already shows a neutral "not available yet" state when the database has no
 * progression RPCs, so this defaults to on.
 */
export function isProgressionEnabled() {
  return process.env.SAKER_PROGRESSION_ENABLED !== "false";
}
