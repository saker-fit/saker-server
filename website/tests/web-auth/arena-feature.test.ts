import { afterEach, describe, expect, it, vi } from "vitest";

import { isArenaEnabled } from "@/lib/arena/feature.mjs";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Arena visibility flag", () => {
  it("is hidden by default", () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "");
    expect(isArenaEnabled()).toBe(false);
  });

  it("stays hidden for anything other than an explicit \"true\"", () => {
    for (const value of ["false", "1", "yes", "TRUE "]) {
      vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", value);
      expect(isArenaEnabled()).toBe(false);
    }
  });

  it("is shown only when explicitly enabled", () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "true");
    expect(isArenaEnabled()).toBe(true);
  });
});
