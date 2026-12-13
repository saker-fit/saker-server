import test from "node:test";
import assert from "node:assert/strict";

import {
  extractHostedBadgeStoragePath,
  isHostedBadgeUrl,
  resolveStoredBadgeAsset,
} from "../../lib/badges/storage.ts";

test("hosted badge URLs resolve to a storage path", () => {
  const url =
    "https://example.supabase.co/storage/v1/object/public/event-badges/official/123/badge_v1_hash.svg?download=1";

  assert.equal(isHostedBadgeUrl(url), true);
  assert.equal(
    extractHostedBadgeStoragePath(url),
    "official/123/badge_v1_hash.svg",
  );
  assert.deepEqual(resolveStoredBadgeAsset(url), {
    kind: "hosted",
    storagePath: "official/123/badge_v1_hash.svg",
  });
});

test("non-hosted badge URLs fail closed", () => {
  const url = "https://cdn.example.com/badges/official.svg";

  assert.equal(isHostedBadgeUrl(url), false);
  assert.equal(extractHostedBadgeStoragePath(url), null);
  assert.deepEqual(resolveStoredBadgeAsset(url), {
    kind: "external",
    storagePath: null,
  });
});

test("missing badge URLs stay missing", () => {
  assert.deepEqual(resolveStoredBadgeAsset(null), {
    kind: "missing",
    storagePath: null,
  });
});
