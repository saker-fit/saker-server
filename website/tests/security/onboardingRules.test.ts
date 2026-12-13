import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateMaxHeartRate,
  heightCmFromFeetInches,
  isOldEnough,
  languageForLocale,
  privacyPresetFromProfile,
  privacyPresetValues,
  resolveOnboardingStep,
  stepAfter,
  stepBefore,
  unitSystemForLocale,
  visibleSteps,
} from "../../lib/onboarding/rules.ts";

test("privacy presets write what the app's privacy step writes", () => {
  assert.deepEqual(privacyPresetValues("private"), {
    settings: { show_workouts: "nobody", show_routines: "nobody", show_nutrition: "nobody", show_sleep: "nobody", allow_compare: "nobody" },
    isPublic: false,
    showHardware: "private",
    levelSharing: false,
  });
  const followers = privacyPresetValues("followers");
  assert.deepEqual(followers.settings, {
    show_workouts: "followers", show_routines: "followers", allow_compare: "followers",
    // OPE-03: health data stays private under every preset.
    show_nutrition: "nobody", show_sleep: "nobody",
  });
  assert.equal(followers.isPublic, false);
  assert.equal(followers.levelSharing, true);
  const open = privacyPresetValues("public");
  assert.equal(open.settings.show_sleep, "nobody");
  assert.equal(open.settings.show_nutrition, "nobody");
  assert.equal(open.settings.show_workouts, "public");
  assert.equal(open.isPublic, true);
  assert.equal(open.showHardware, "public");
});

test("a saved profile reads back as its preset; anything mixed is Followers", () => {
  assert.equal(privacyPresetFromProfile(privacyPresetValues("private").settings, false), "private");
  assert.equal(privacyPresetFromProfile(privacyPresetValues("public").settings, true), "public");
  assert.equal(privacyPresetFromProfile(privacyPresetValues("public").settings, false), "followers");
  assert.equal(privacyPresetFromProfile({}, false), "followers");
  assert.equal(privacyPresetFromProfile(null, true), "followers");
});

test("units follow the browser locale like the app's device defaults", () => {
  assert.equal(unitSystemForLocale("en-US"), "imperial");
  assert.equal(unitSystemForLocale("en-GB"), "metric");
  assert.equal(unitSystemForLocale("my-MM"), "imperial");
  assert.equal(unitSystemForLocale("de"), "imperial");
  assert.equal(unitSystemForLocale("not a locale"), "imperial");
  assert.equal(languageForLocale("es-MX"), "es");
  assert.equal(languageForLocale("ja-JP"), null);
});

test("the 13+ rule counts a 13th birthday, and max heart rate is 220 − age", () => {
  assert.equal(isOldEnough("2013-11-12", "2026-11-12"), true);
  assert.equal(isOldEnough("2013-11-13", "2026-11-12"), false);
  assert.equal(isOldEnough("2026-02-30", "2026-11-12"), false);
  assert.equal(estimateMaxHeartRate("1996-11-13", "2026-11-12"), 191);
  assert.equal(estimateMaxHeartRate(null, "2026-11-12"), null);
});

test("height converts feet and inches to centimetres", () => {
  assert.equal(heightCmFromFeetInches(5, 10), 177.8);
  assert.equal(heightCmFromFeetInches(5, 12), null);
  assert.equal(heightCmFromFeetInches(Number.NaN, 0), null);
});

test("steps resume like the app: no name means Your profile; Privacy only with Social", () => {
  assert.equal(resolveOnboardingStep("finish", { hasDisplayName: false, socialEnabled: true }), "profile");
  assert.equal(resolveOnboardingStep(undefined, { hasDisplayName: true, socialEnabled: true }), "modules");
  assert.equal(resolveOnboardingStep("privacy", { hasDisplayName: true, socialEnabled: false }), "about");
  assert.equal(resolveOnboardingStep("about", { hasDisplayName: true, socialEnabled: false }), "about");
  assert.deepEqual(visibleSteps(false), ["profile", "modules", "about", "finish"]);
  assert.equal(stepAfter("modules", true), "privacy");
  assert.equal(stepAfter("modules", false), "about");
  assert.equal(stepBefore("about", false), "modules");
  assert.equal(stepAfter("finish", true), null);
});
