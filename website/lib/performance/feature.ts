export function isPerformanceEnabled() {
  return process.env.SAKER_PERFORMANCE_ENABLED !== "false";
}

/**
 * The stored database snapshot (get_my_performance_snapshot) uses different
 * formulas, units and trial ratios from the TypeScript engine, so the page
 * scores with the TypeScript engine unless this is explicitly turned on.
 */
export function isDerivedPerformanceSnapshotEnabled() {
  return process.env.SAKER_PERFORMANCE_DERIVED_SNAPSHOT === "true";
}

/** A stored snapshot older than this is ignored even when enabled. */
export const DERIVED_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
