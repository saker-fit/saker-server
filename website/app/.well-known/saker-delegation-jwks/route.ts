import { getRuntime } from "@/lib/connect-ai/runtime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const r = getRuntime();
  if (!r)
    return Response.json(
      { error: "unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  const { kty, crv, x, y, kid } = r.config.signingJwk;
  return Response.json(
    {
      keys: [
        { kty, crv, x, y, kid, alg: "ES256", use: "sig" },
        ...(r.config.previousPublicKeys ?? []).map((key) => ({
          ...key,
          alg: "ES256",
          use: "sig",
        })),
      ],
    },
    { headers: { "Cache-Control": "public, max-age=30" } },
  );
}
