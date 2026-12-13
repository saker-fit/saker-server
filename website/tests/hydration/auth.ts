import type { BrowserContext } from "@playwright/test";

const fixtureUserId = "00000000-0000-4000-8000-000000000001";
const fixtureSessionExpiresAt = 4_102_444_800;

function base64url(value: string) {
  return Buffer.from(value).toString("base64url");
}

function createFixtureAccessToken() {
  const header = base64url(JSON.stringify({ alg: "none", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      exp: fixtureSessionExpiresAt,
      role: "authenticated",
      sub: fixtureUserId,
    }),
  );

  return `${header}.${payload}.sig`;
}

export async function addFixtureAuthCookie(context: BrowserContext, baseURL: string) {
  const session = {
    access_token: createFixtureAccessToken(),
    expires_at: fixtureSessionExpiresAt,
    refresh_token: "refresh-token",
    token_type: "bearer",
  };

  await context.addCookies([
    {
      name: "sb-127-auth-token",
      url: baseURL,
      value: `base64-${base64url(JSON.stringify(session))}`,
    },
  ]);
}
