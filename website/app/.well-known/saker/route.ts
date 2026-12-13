import { SakerClient } from "@saker/api-client";
import { apiOptions, getRuntime } from "@/lib/connect-ai/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

// The canonical website serves discovery without redirecting to the API host.
// Only public metadata is fetched; caller cookies and credentials never leave here.
export async function GET(request: Request) {
  const r = getRuntime();
  try {
    if (!r) throw new Error("Discovery not configured");
    const canonical = new URL("/.well-known/saker", r.config.apiOrigin).href;
    const upstream = new URL("/.well-known/saker", r.config.apiBase).href;
    const instance = r.config.apiBase + "/instance";
    if (canonical === upstream) throw new Error("Recursive discovery configuration");
    const discovery = await new SakerClient({
      ...apiOptions(r.config),
      maximumResponseBytes: 16384,
      accessToken: () => { throw new Error("Public discovery cannot authenticate"); },
      fetch: async (input, init) => {
        const url = String(input);
        if (url !== canonical && url !== instance) throw new Error("Unexpected discovery URL");
        return fetch(url === canonical ? upstream : instance, {
          ...init,
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
        });
      },
    }).discover({
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
    });
    // Official decoders strip unknown fields and verify both documents against all pins.
    return Response.json(discovery, { headers });
  } catch {
    return Response.json(
      { error: "Saker API discovery is temporarily unavailable." },
      { status: 503, headers },
    );
  }
}
