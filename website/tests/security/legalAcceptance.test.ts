import test from "node:test";
import assert from "node:assert/strict";
import { TERMS_DOCUMENT, TERMS_SIGNUP_METADATA, TERMS_VERSION } from "../../lib/auth/legal-acceptance.ts";

// The sign-up trigger (create_user_profile_on_signup) records acceptance only
// for this document name and a version matching ^[A-Za-z0-9._-]{1,32}$.
test("sign-up Terms metadata is in the shape the database trigger records", () => {
  assert.equal(TERMS_DOCUMENT, "terms_privacy_age13");
  assert.match(TERMS_VERSION, /^[A-Za-z0-9._-]{1,32}$/);
  assert.deepEqual(TERMS_SIGNUP_METADATA, { terms_document: TERMS_DOCUMENT, terms_version: TERMS_VERSION });
});
