import test from "node:test";
import assert from "node:assert/strict";

import { parseHttpsUrl } from "../../lib/security/url.ts";

test("HTTPS URL helper accepts secure URLs", () => {
  assert.equal(parseHttpsUrl("https://example.com")?.toString(), "https://example.com/");
});

test("HTTPS URL helper rejects insecure and executable schemes", () => {
  for (const value of [
    "http://example.com",
    "javascript:alert(1)",
    "data:text/html,hello",
    "ftp://example.com/file.svg",
  ]) {
    assert.equal(parseHttpsUrl(value), null, value);
  }
});
