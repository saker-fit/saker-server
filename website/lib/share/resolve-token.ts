import { isHostedBadgeUrl } from "@/lib/badges/storage";
import { parseHttpsUrl } from "@/lib/security/url";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * "signin_required": the resolver only answers signed-in callers (it raises
 * 42501 otherwise), and the website does not widen that with anon or the
 * service role. A signed-out visitor is asked to sign in instead.
 */
export type ShareTokenStatus = "active" | "expired" | "revoked" | "unavailable" | "signin_required";

export interface ResolvedShareToken {
  tokenStatus: ShareTokenStatus;
  eventName: string | null;
  eventDate: string | null;
  locationString: string | null;
  visibility: "public" | "unlisted" | null;
  status: "draft" | "published" | "archived" | null;
  canonicalDistanceMeters: number | null;
  websiteUrl: string | null;
  officialSvgUrl: string | null;
  sportKey: string | null;
  parentEventId: string | null;
  parentEventName: string | null;
  metadata: Record<string, unknown> | null;
}

function normalizeTokenRow(data: any): ResolvedShareToken {
  return {
    tokenStatus: data?.token_status ?? "expired",
    eventName: data?.event_name ?? null,
    eventDate: data?.event_date ?? null,
    locationString: data?.location_string ?? null,
    visibility: data?.visibility ?? null,
    status: data?.status ?? null,
    canonicalDistanceMeters: data?.canonical_distance_meters ?? null,
    websiteUrl:
      typeof data?.website_url === "string" && parseHttpsUrl(data.website_url)
        ? data.website_url
        : null,
    officialSvgUrl:
      typeof data?.official_svg_url === "string" && isHostedBadgeUrl(data.official_svg_url)
        ? data.official_svg_url
        : null,
    sportKey: data?.sport_key ?? null,
    parentEventId: data?.parent_event_id ?? null,
    parentEventName: data?.parent_event_name ?? null,
    metadata: data?.metadata ?? null,
  };
}

export async function resolveShareToken(token: string): Promise<ResolvedShareToken> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || user.is_anonymous) return normalizeTokenRow({ token_status: "signin_required" });

  const { data, error } = await supabase
    .rpc("resolve_event_share_token", { p_token: token })
    .maybeSingle();

  if (error) {
    // A session that ended between the check and the call.
    if (error.code === "42501") return normalizeTokenRow({ token_status: "signin_required" });
    throw error;
  }

  return normalizeTokenRow(data);
}
