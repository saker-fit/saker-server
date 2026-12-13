
import { reportDiagnostic } from '@/lib/security/diagnostics';
import { NextResponse } from "next/server";

import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { buildAthleteProfileExport } from "@/lib/athleteProfileExport/service";
import { readBoundedText } from "@/lib/security/mutations";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/security/request-origin";

const FORBIDDEN_SUBJECT_PARAMS = new Set(["athleteid", "userid", "profileid", "id"]);

function hasForbiddenQueryParam(request: Request) {
  const url = new URL(request.url);
  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_SUBJECT_PARAMS.has(key.toLowerCase())) {
      return true;
    }
  }
  return false;
}

// The export takes no options; anything beyond a tiny JSON object is refused
// before it is buffered.
const MAX_EXPORT_BODY_BYTES = 4096;

async function bodyHasForbiddenSubjectParam(request: Request) {
  let rawBody: string;
  try {
    rawBody = await readBoundedText(request, MAX_EXPORT_BODY_BYTES);
  } catch {
    return { invalid: true, forbidden: false };
  }
  if (!rawBody.trim()) {
    return { invalid: false, forbidden: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { invalid: true, forbidden: false };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { invalid: true, forbidden: false };
  }

  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_SUBJECT_PARAMS.has(key.toLowerCase())) {
      return { invalid: false, forbidden: true };
    }
  }

  return { invalid: false, forbidden: false };
}

function isAllowedSameOriginPost(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== requestOrigin(request)) {
    return false;
  }

  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase() ?? null;
  if (secFetchSite === "cross-site" || secFetchSite === "same-site") {
    return false;
  }

  return true;
}

function jsonError(error: string, status: number) {
  return NextResponse.json(
    { error },
    {
      status,
      headers: {
        "Cache-Control": "private, no-store",
      },
    },
  );
}

export async function POST(request: Request) {
  if (!isAllowedSameOriginPost(request)) {
    return jsonError("Forbidden", 403);
  }

  if (hasForbiddenQueryParam(request)) {
    return jsonError("Invalid export request.", 400);
  }

  const bodyCheck = await bodyHasForbiddenSubjectParam(request);
  if (bodyCheck.invalid || bodyCheck.forbidden) {
    return jsonError("Invalid export request.", 400);
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);

  if (!user) {
    return jsonError("Authentication required.", 401);
  }

  // The export reads every exportable table for the account.
  const limit = await checkRateLimit(RATE_LIMITS.athleteExport, user.id);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many exports. Wait a minute and try again." },
      { status: 429, headers: { "Cache-Control": "private, no-store", "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const now = new Date();
  try {
    const exportBody = await buildAthleteProfileExport({
      client: supabase,
      userId: user.id,
      now,
    });
    const filename = `saker-athlete-profile-${now.toISOString().slice(0, 10)}.json`;

    return new Response(JSON.stringify(exportBody, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Saker-Export-Status": exportBody.data_quality.notes.some((note) => note.code.endsWith("_unavailable")) ? "partial" : "complete",
      },
    });
  } catch (error) {
    reportDiagnostic('athlete.export', 'failed', error);
    return jsonError("Unable to export athlete profile right now.", 500);
  }
}
