import test from "node:test";
import assert from "node:assert/strict";

import { externalBadgeExampleInApp, externalBadgeExampleWithDisclaimer, officialBadgeExample } from "../../lib/badges/examples.ts";
import { resolveBadgePalette } from "../../lib/badges/badgePalette.ts";
import { generateEventBadge } from "../../lib/badges/generateEventBadge.ts";
import { generateEventBadgeSvg } from "../../lib/badges/generateEventBadgeSvg.ts";
import type { ResolvedBadgeData } from "../../lib/badges/resolveEventBadgeData.ts";
import { validateGeneratedSvg } from "../../lib/badges/svgValidation.ts";
import { US_STATE_OPTIONS } from "../../lib/badges/usStates.ts";

function baseResolvedBadgeData() {
  return {
    eventId: "00000000-0000-0000-0000-000000000001",
    sportKey: "running",
    sportLabel: "Running",
    dateOrTbd: "2026-03-09",
    location: {
      city: "PHOENIX",
      state: "AZ",
      country: "US",
    },
    distanceLabel: "MARATHON",
    styleVersion: 1,
    badgeInput: officialBadgeExample,
    badgeConfig: {
      variant: "official_dark",
      label_mode: "official",
      has_state_outline: true,
    },
  } satisfies ResolvedBadgeData;
}

test("generator returns valid SVG and remains deterministic", () => {
  const first = generateEventBadge(baseResolvedBadgeData());
  const second = generateEventBadge(baseResolvedBadgeData());

  assert.equal(first.badgeHash, second.badgeHash);
  assert.equal(first.svg, second.svg);
  assert.ok(first.svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.deepEqual(validateGeneratedSvg(first.svg), []);
});

test("badge output omits legacy label-card wording even when label modes are present", () => {
  const svg = generateEventBadgeSvg({
    ...officialBadgeExample,
    labelMode: "event_record",
  });

  assert.doesNotMatch(svg, /OFFICIAL SAKER EVENT/);
  assert.doesNotMatch(svg, /EVENT RECORD/);
  assert.doesNotMatch(svg, /VERIFIED RESULT/);
});

test("external variant never renders official wording", () => {
  const svg = generateEventBadgeSvg({
    ...externalBadgeExampleInApp,
    labelMode: "official",
  });

  assert.doesNotMatch(svg, /OFFICIAL SAKER EVENT/);
  assert.match(svg, /\{\{athleteName\}\}/);
});

test("verified external badges no longer render verification tag copy in the layout", () => {
  const verifiedSvg = generateEventBadgeSvg({
    ...externalBadgeExampleInApp,
    verified: true,
    labelMode: "event_record",
  });
  const unverifiedSvg = generateEventBadgeSvg({
    ...externalBadgeExampleInApp,
    verified: false,
    labelMode: "verified_result",
  });

  assert.doesNotMatch(verifiedSvg, /VERIFIED RESULT/);
  assert.doesNotMatch(verifiedSvg, /EVENT RECORD/);
  assert.doesNotMatch(unverifiedSvg, /EVENT RECORD/);
  assert.doesNotMatch(unverifiedSvg, /VERIFIED RESULT/);
});

test("event titles wrap to a second line before truncating", () => {
  const svg = generateEventBadgeSvg(externalBadgeExampleInApp);

  assert.match(svg, /badge-title-line-1/);
  assert.match(svg, /badge-title-line-2/);
  assert.doesNotMatch(svg, /ROCK &apos;N&apos; ROLL SAN DIEGO…/);
});

test("only the second title line truncates when content is still too long", () => {
  const svg = generateEventBadgeSvg({
    ...externalBadgeExampleInApp,
    eventName:
      "ROCK N ROLL SAN DIEGO MARATHON PRESENTED BY A VERY LONG ORGANIZER TITLE THAT MUST TRUNCATE",
  });

  assert.match(svg, /badge-title-line-2/);
  assert.match(svg, /…/);
});

test("disclaimer only renders when enabled", () => {
  const withDisclaimer = generateEventBadgeSvg(externalBadgeExampleWithDisclaimer);
  const withoutDisclaimer = generateEventBadgeSvg({
    ...externalBadgeExampleWithDisclaimer,
    showDisclaimer: false,
  });

  assert.match(withDisclaimer, /Independent event record in Saker/);
  assert.doesNotMatch(withoutDisclaimer, /Independent event record in Saker/);
});

test("invalid state codes omit outlines cleanly", () => {
  const svg = generateEventBadgeSvg({
    ...officialBadgeExample,
    stateCode: "XX",
    stateOutlineSvg: null,
  });

  assert.doesNotMatch(svg, /badge-state-outline/);
  assert.match(svg, /badge-left-zone/);
});

test("all configured US state codes render atlas-derived outlines", () => {
  for (const state of US_STATE_OPTIONS) {
    if (!state.code) continue;
    const svg = generateEventBadgeSvg({
      ...externalBadgeExampleInApp,
      stateCode: state.code,
    });

    assert.match(svg, /badge-state-outline/, `missing outline for ${state.code}`);
  }
});

test("right-side fields map athlete name and result time without rendering result type", () => {
  const svg = generateEventBadgeSvg({
    ...externalBadgeExampleInApp,
    personalizationMode: "filled",
    athleteName: "Alex Rivera",
    resultLabel: "04:23:01",
    resultTypeLabel: "Marathon",
  });

  assert.match(svg, /badge-right-top/);
  assert.match(svg, /Alex Rivera/);
  assert.match(svg, /badge-result-label/);
  assert.match(svg, /04:23:01/);
  assert.doesNotMatch(svg, /badge-result-type/);
  assert.doesNotMatch(svg, />Marathon</);
});

test("template mode emits explicit personalization placeholders on the right side", () => {
  const svg = generateEventBadgeSvg(externalBadgeExampleInApp);

  assert.match(svg, /badge-right-top/);
  assert.match(svg, /\{\{athleteName\}\}/);
  assert.match(svg, /badge-result-label/);
  assert.match(svg, /\{\{resultTime\}\}/);
  assert.doesNotMatch(svg, /badge-result-type/);
  assert.doesNotMatch(svg, /\{\{resultType\}\}/);
});

test("result label falls back to a neutral placeholder instead of the event category", () => {
  const svg = generateEventBadgeSvg({
    ...externalBadgeExampleInApp,
    personalizationMode: "filled",
    resultLabel: "",
    resultTypeLabel: "Marathon",
  });

  assert.match(svg, /TIME TBD/);
  assert.doesNotMatch(svg, />Marathon</);
});

test("logo markup is inlined from the real brand asset", () => {
  const svg = generateEventBadgeSvg(officialBadgeExample);
  assert.match(svg, /m 539\.59766,221\.5625/);
});

test("state and discipline mapping produce deterministic accent variation", () => {
  const arizonaRun = resolveBadgePalette({
    ...externalBadgeExampleInApp,
    stateCode: "AZ",
    discipline: "run",
    accentColor: undefined,
  });
  const dcHyrox = resolveBadgePalette({
    ...officialBadgeExample,
    stateCode: "DC",
    discipline: "hyrox",
    accentColor: undefined,
  });

  assert.notEqual(arizonaRun.accent, dcHyrox.accent);
  assert.notEqual(arizonaRun.divider, dcHyrox.divider);
  assert.notEqual(arizonaRun.stateOutline, dcHyrox.stateOutline);
});
