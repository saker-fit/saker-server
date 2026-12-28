import { expect, it } from "vitest";

import { buildLoginUrl, normalizeInternalRedirectPath } from "@/lib/auth/redirect";

it("keeps paths on this site and refuses everything that leads to another", () => {
  expect(normalizeInternalRedirectPath("/calendar?day=1#x", "/dashboard")).toBe("/calendar?day=1#x");
  for (const value of [
    "//evil.example",
    "/.//evil.example",
    "/..//evil.example",
    "/x/..//evil.example",
    "/%2e//evil.example",
    "/%2e%2e//evil.example",
    "/\t/evil.example",
    "/\\evil.example",
    "https://evil.example",
  ])
    expect(normalizeInternalRedirectPath(value, "/dashboard"), value).toBe("/dashboard");
  expect(buildLoginUrl("/.//evil.example")).toBe("/login?next=%2Fops");
});
