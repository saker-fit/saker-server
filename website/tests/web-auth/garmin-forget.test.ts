import { expect, it, vi } from "vitest";

import { forgetGarminLink } from "@/lib/account-deletion/garmin";

it("asks the Saker API to forget the caller's Garmin link, over https only", async () => {
  const fetchImpl = vi.fn(async () => new Response("{}"));
  // On Saker Cloud the announced origin is the website, which must never get the sign-in.
  const env = { SAKER_API_ORIGIN: "https://site.test", SAKER_API_BASE_URI: "https://api.test/api/v1" };
  expect(await forgetGarminLink("t", { env: {}, fetchImpl })).toBe("not_configured");
  expect(await forgetGarminLink("t", { env: { SAKER_API_BASE_URI: "http://api.test/api/v1" }, fetchImpl })).toBe("not_configured");
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(await forgetGarminLink("t", { env, fetchImpl })).toBe("done");
  const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
  expect(url.href).toBe("https://api.test/api/v1/garmin/link");
  expect(init).toMatchObject({ method: "DELETE", headers: { authorization: "Bearer t" }, redirect: "error" });
  fetchImpl.mockResolvedValue(new Response("", { status: 503 }));
  expect(await forgetGarminLink("t", { env, fetchImpl })).toBe("failed");
  fetchImpl.mockRejectedValue(new Error("down"));
  expect(await forgetGarminLink("t", { env, fetchImpl })).toBe("failed");
});
