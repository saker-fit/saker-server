import { z } from "zod";

import { logErrorEvent, routePattern, safeDigest, safeErrorName } from "@/lib/security/error-report";
import { MutationRequestError, readBoundedText, requireMutationOrigin } from "@/lib/security/mutations";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { reportSource } from "@/lib/security/report-source";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024;
const CLIENT_REPORTS = { name: "client-error-report", limit: 20, windowSeconds: 60 };
const headers = { "Cache-Control": "no-store" };
const schema = z.strictObject({
  kind: z.enum(["error", "unhandledrejection", "boundary"]),
  name: z.string().max(60).optional(),
  digest: z.string().max(80).optional(),
  path: z.string().max(300),
});

const empty = (status: number) => new Response(null, { status, headers });

/**
 * Browser error reports from this site's own pages (signed in or not). The
 * body is tiny and fixed in shape; anything else is refused before it is read.
 */
export async function POST(request: Request) {
  try {
    requireMutationOrigin(request);
    if (!request.headers.get("content-type")?.startsWith("application/json") || request.headers.has("content-encoding")) return empty(415);
    const parsed = schema.safeParse(JSON.parse(await readBoundedText(request, MAX_BODY_BYTES)));
    if (!parsed.success) return empty(400);
    if (!(await checkRateLimit(CLIENT_REPORTS, reportSource(request))).allowed) return empty(429);
    logErrorEvent({
      source: "client",
      kind: parsed.data.kind,
      name: safeErrorName(parsed.data.name),
      digest: safeDigest(parsed.data.digest),
      route: routePattern(parsed.data.path),
    });
    return empty(204);
  } catch (error) {
    return empty(error instanceof MutationRequestError ? error.status : 400);
  }
}
