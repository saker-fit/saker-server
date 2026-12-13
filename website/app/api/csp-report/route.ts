import { blockedSource, logErrorEvent, pathOfUrl, safeDirective } from "@/lib/security/error-report";
import { readBoundedText } from "@/lib/security/mutations";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { reportSource } from "@/lib/security/report-source";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_REPORTS_PER_REQUEST = 5;
const CSP_REPORTS = { name: "csp-report", limit: 30, windowSeconds: 60 };
const headers = { "Cache-Control": "no-store" };
const empty = (status: number) => new Response(null, { status, headers });

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);

/** Both report formats browsers send: the older `csp-report` object and the Reporting API array. */
function violations(payload: unknown): Fields[] {
  if (Array.isArray(payload)) {
    return payload
      .filter((item): item is Fields => isObject(item) && item.type === "csp-violation" && isObject(item.body))
      .map((item) => {
        const body = item.body as Fields;
        return {
          document: body.documentURL,
          directive: body.effectiveDirective,
          blocked: body.blockedURL,
          disposition: body.disposition,
        };
      });
  }
  const report = isObject(payload) ? payload["csp-report"] : null;
  if (!isObject(report)) return [];
  return [{
    document: report["document-uri"],
    directive: report["effective-directive"] ?? report["violated-directive"],
    blocked: report["blocked-uri"],
    disposition: report.disposition,
  }];
}

/**
 * Where browsers send Content-Security-Policy violations (the report-uri of
 * the site policy). Browsers post these without an Origin header to check, so
 * the guards are the content type, a size cap and a per-source limit. Only the
 * directive, the blocked origin and the route shape of the page are logged.
 */
export async function POST(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/csp-report") && !type.startsWith("application/reports+json")) return empty(415);
  try {
    const payload: unknown = JSON.parse(await readBoundedText(request, MAX_BODY_BYTES));
    if (!(await checkRateLimit(CSP_REPORTS, reportSource(request))).allowed) return empty(429);
    for (const violation of violations(payload).slice(0, MAX_REPORTS_PER_REQUEST)) {
      logErrorEvent({
        source: "csp",
        directive: safeDirective(violation.directive),
        blocked: blockedSource(violation.blocked),
        route: pathOfUrl(violation.document),
        disposition: violation.disposition === "report" ? "report" : "enforce",
      });
    }
    return empty(204);
  } catch {
    return empty(400);
  }
}
