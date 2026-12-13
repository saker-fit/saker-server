import { afterEach, describe, expect, it } from "vitest";

import { isPerformanceEnabled } from "@/lib/performance/feature";

const originalValue = process.env.SAKER_PERFORMANCE_ENABLED;

afterEach(() => {
  if (originalValue === undefined) {
    delete process.env.SAKER_PERFORMANCE_ENABLED;
  } else {
    process.env.SAKER_PERFORMANCE_ENABLED = originalValue;
  }
});

describe("Performance release flag", () => {
  it("is enabled by default after the Release 1 rollout", () => {
    delete process.env.SAKER_PERFORMANCE_ENABLED;
    expect(isPerformanceEnabled()).toBe(true);
  });

  it("supports an explicit server-side rollback", () => {
    process.env.SAKER_PERFORMANCE_ENABLED = "false";
    expect(isPerformanceEnabled()).toBe(false);
  });

  it("remains enabled when explicitly set", () => {
    process.env.SAKER_PERFORMANCE_ENABLED = "true";
    expect(isPerformanceEnabled()).toBe(true);
  });
});
