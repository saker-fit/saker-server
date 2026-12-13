import { NextResponse } from "next/server";
import { MutationRequestError, readMutationJson } from "@/lib/security/mutations";

import { isHostedBadgeUrl, resolveStoredBadgeAsset } from "@/lib/badges/storage";
import { ADMIN_MFA_REQUIRED_MESSAGE, getAdminAccess } from "@/lib/auth/isAdmin";
import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { generateEventBadge } from "@/lib/badges/generateEventBadge";
import {
  resolveEventBadgeData,
  type OfficialEventBadgeRow,
} from "@/lib/badges/resolveEventBadgeData";
import { validateGeneratedSvg } from "@/lib/badges/svgValidation";
import { asJson } from "@/lib/supabase/typed";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";

type Context = {
  params: Promise<{ id: string }>;
};

const EVENT_BADGE_SELECT =
  "id, name, date, sport_key, location, distance_category, official_svg_url, canonical_distance_meters, website_url, status, parent_event_id, metadata, badge_hash, badge_style_version, badge_config";


function toRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

async function requireAdminUser() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
    error: authError,
  } = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);

  if (authError || !user) {
    return { user: null, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  const access = await getAdminAccess(user.id);
  if (access === "needs_mfa") {
    return {
      user: null,
      response: NextResponse.json({ error: ADMIN_MFA_REQUIRED_MESSAGE, code: "admin_mfa_required" }, { status: 403 }),
    };
  }
  if (access !== "admin") {
    return { user: null, response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }

  return { user, response: null };
}

async function resolveGeneratedBadge(params: {
  adminClient: ReturnType<typeof createSupabaseAdminClient>;
  event: OfficialEventBadgeRow;
}) {
  const sportLabelCache = new Map<string, string | null>();

  return resolveEventBadgeData({
    event: params.event,
    getParentEvent: async (id: string) => {
      const { data } = await params.adminClient
        .from("official_events")
        .select(EVENT_BADGE_SELECT)
        .eq("id", id)
        .maybeSingle<OfficialEventBadgeRow>();

      return data ?? null;
    },
    getSportLabel: async (sportKey: string) => {
      if (sportLabelCache.has(sportKey)) {
        return sportLabelCache.get(sportKey) ?? null;
      }

      const { data } = await params.adminClient
        .from("sport_types")
        .select("display_name")
        .eq("key", sportKey)
        .maybeSingle<{ display_name: string | null }>();

      const label = data?.display_name ?? null;
      sportLabelCache.set(sportKey, label);
      return label;
    },
  });
}


// Served on the main origin: sandbox the SVG so any script in it cannot run
// with site privileges, and never let the browser sniff another type.
const SVG_RESPONSE_HEADERS = {
  "content-type": "image/svg+xml; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
};

// Storage and database errors can include internal details: log only the step
// and a short machine code (never the upstream message), return a fixed message.
function badgeFailure(step: string, error: unknown, message: string) {
  const raw = error && typeof error === "object" && "code" in error ? (error as { code: unknown }).code : null;
  const code = typeof raw === "string" && /^[A-Za-z0-9_.-]{1,32}$/.test(raw) ? raw : "unknown";
  console.error(`[generate-badge] ${step} failed: code=${code}`);
  return NextResponse.json({ error: message }, { status: 500, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request, context: Context) {
  const params = await context.params;
  const eventId = params.id;

  const auth = await requireAdminUser();
  if (auth.response) return auth.response;

  const adminClient = createSupabaseAdminClient();
  const url = new URL(request.url);
  const isPreview = url.searchParams.get("preview") === "1";

  if (isPreview) {
    // `preview=1` used to proxy the previously stored `official_svg_url`, which left
    // old badge artwork visible in admin even after the new renderer existed. Preview
    // now renders the current deterministic generator output directly.
    const { data: event, error } = await adminClient
      .from("official_events")
      .select(EVENT_BADGE_SELECT)
      .eq("id", eventId)
      .maybeSingle<OfficialEventBadgeRow>();

    if (error) {
      return badgeFailure("load_preview_event", error, "Failed to load preview event.");
    }

    if (!event) {
      return NextResponse.json({ error: "Badge preview not found" }, { status: 404 });
    }

    const resolved = await resolveGeneratedBadge({
      adminClient,
      event,
    });
    const { svg } = generateEventBadge(resolved);

    return new Response(Buffer.from(svg, "utf8"), {
      status: 200,
      headers: SVG_RESPONSE_HEADERS,
    });
  }

  const { data: event, error } = await adminClient
    .from("official_events")
    .select("official_svg_url")
    .eq("id", eventId)
    .maybeSingle<{ official_svg_url: string | null }>();

  if (error) {
    return badgeFailure("load_badge_url", error, "Failed to load badge URL.");
  }

  const storedUrl = event?.official_svg_url;
  if (!storedUrl) {
    return NextResponse.json({ error: "Badge not found" }, { status: 404 });
  }

  const badgeAsset = resolveStoredBadgeAsset(storedUrl);
  if (badgeAsset.kind === "hosted") {
    const download = await adminClient.storage.from("event-badges").download(badgeAsset.storagePath);
    if (download.error || !download.data) {
      return badgeFailure("load_badge_asset", download.error, "Failed to load badge asset.");
    }

    const bytes = Buffer.from(await download.data.arrayBuffer());
    return new Response(bytes, {
      status: 200,
      headers: SVG_RESPONSE_HEADERS,
    });
  }

  return NextResponse.json({
    error: "Badge asset must be regenerated because this event still points to a non-hosted URL.",
  }, { status: 409 });
}

export async function POST(request: Request, context: Context) {
  const params = await context.params;
  const eventId = params.id;
  const auth = await requireAdminUser();
  if (auth.response) return auth.response;
  const user = auth.user!;

  let body: { force?: boolean };
  try {
    const value = await readMutationJson(request, 4096);
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some((key) => key !== "force") ||
        ("force" in value && typeof value.force !== "boolean")) {
      return NextResponse.json({ error: "Invalid badge request." }, { status: 400 });
    }
    body = value;
  } catch (error) {
    return NextResponse.json({ error: "Invalid badge request." }, { status: error instanceof MutationRequestError ? error.status : 400 });
  }

  // Counted in the shared store, not per serverless instance.
  const limit = await checkRateLimit(RATE_LIMITS.badgeGenerate, user.id);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: "Too many requests",
        retry_after_ms: limit.retryAfterSeconds * 1000,
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(limit.retryAfterSeconds),
        },
      },
    );
  }

  const force = body.force === true;

  const adminClient = createSupabaseAdminClient();

  const { data: event, error: eventError } = await adminClient
    .from("official_events")
    .select(EVENT_BADGE_SELECT)
    .eq("id", eventId)
    .maybeSingle<OfficialEventBadgeRow>();

  if (eventError) {
    return badgeFailure("load_event", eventError, "Failed to load event.");
  }

  if (!event) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const resolved = await resolveGeneratedBadge({
    adminClient,
    event,
  });

  const { svg, badgeHash } = generateEventBadge(resolved);
  const warnings = validateGeneratedSvg(svg);

  if (!force && event.badge_hash === badgeHash && event.official_svg_url) {
    return NextResponse.json({
      official_svg_url: event.official_svg_url,
      badge_hash: event.badge_hash,
      badge_style_version: resolved.styleVersion,
      warnings,
      skipped: true,
    });
  }

  const filePath = `official/${event.id}/badge_v${resolved.styleVersion}_${badgeHash}.svg`;
  const uploadResult = await adminClient.storage
    .from("event-badges")
    .upload(filePath, Buffer.from(svg, "utf8"), {
      cacheControl: "0",
      contentType: "image/svg+xml",
      upsert: true,
    });

  if (uploadResult.error) {
    return badgeFailure("upload_badge", uploadResult.error, "Badge upload failed.");
  }

  const {
    data: { publicUrl },
  } = adminClient.storage.from("event-badges").getPublicUrl(filePath);

  const metadata = toRecord(event.metadata);
  if (event.official_svg_url && !isHostedBadgeUrl(event.official_svg_url) && !metadata.source_svg_url) {
    metadata.source_svg_url = event.official_svg_url;
  }

  const { error: updateError } = await adminClient
    .from("official_events")
    .update({
      official_svg_url: publicUrl,
      badge_hash: badgeHash,
      badge_style_version: resolved.styleVersion,
      badge_config: asJson(resolved.badgeConfig),
      metadata: asJson(metadata),
    })
    .eq("id", event.id);

  if (updateError) {
    return badgeFailure("update_event_badge", updateError, "Failed to update event badge fields.");
  }

  return NextResponse.json({
    official_svg_url: publicUrl,
    badge_hash: badgeHash,
    badge_style_version: resolved.styleVersion,
    warnings,
  });
}
