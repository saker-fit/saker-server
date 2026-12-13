import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { avatarOwnerPattern, avatarFilePattern } from "@/lib/settings/avatar-display";
import { PROFILE_AVATAR_BUCKET, PROFILE_AVATAR_MAX_BYTES, isAllowedAvatarMimeType } from "@/lib/settings/validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const privateHeaders = { "Cache-Control": "private, no-store", "Vary": "Cookie", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" };
// Only the caller's browser may reuse the bytes, and only for the same session
// cookie. Web and mobile uploads each write a new object name, so a changed avatar is a
// new URL and is never served stale. Denials stay no-store.
const servedHeaders = { ...privateHeaders, "Cache-Control": "private, max-age=300, stale-while-revalidate=600" };
function denied(status = 404) { return NextResponse.json({ error: "Avatar unavailable." }, { status, headers: privateHeaders }); }

export async function GET(request: NextRequest) {
  const owner = request.nextUrl.searchParams.get("owner") ?? "";
  const file = request.nextUrl.searchParams.get("file") ?? "";
  if (!avatarOwnerPattern.test(owner) || !avatarFilePattern.test(file) || request.headers.get("sec-fetch-site") === "cross-site") return denied();
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !getSakerAccountUser(user)) return denied(401);
    // Caller credentials, Storage's profile-view permission and live SID fence
    // govern retrieval. No service role, public bucket, or reusable bearer URL.
    const { data, error } = await supabase.storage.from(PROFILE_AVATAR_BUCKET).download(`${owner}/${file}`);
    if (error || !data || data.size > PROFILE_AVATAR_MAX_BYTES || !isAllowedAvatarMimeType(data.type)) return denied();
    return new Response(data, { headers: { ...servedHeaders, "Content-Type": data.type } });
  } catch { return denied(503); }
}
