import { describe, expect, it } from "vitest";

import { DISPLAY_NAME_MAX_LENGTH } from "@/lib/onboarding/rules";
import { PROFILE_DISPLAY_NAME_MAX_LENGTH } from "@/lib/settings/validation";

describe("display name length", () => {
  // The database rejects longer names (user_profiles_display_name_length_chk),
  // so a larger limit here would turn into a failed save.
  it("matches the database limit of 40 in onboarding and in settings", () => {
    expect(DISPLAY_NAME_MAX_LENGTH).toBe(40);
    expect(PROFILE_DISPLAY_NAME_MAX_LENGTH).toBe(40);
  });
});
