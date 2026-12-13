import { SELF_HOSTED } from "../self-hosted.mjs";

function siteOrigin(): string | null {
  try {
    return new URL(process.env.NEXT_PUBLIC_SITE_URL?.trim() ?? "").origin;
  } catch {
    return null;
  }
}

/**
 * The public origin a request was sent to. On Vercel that is the request's
 * own URL. A self-hosted server's site runs behind the server's gateway,
 * where Next.js sees only its local listening address, so the server's own
 * public address (NEXT_PUBLIC_SITE_URL, set by its kit) is the origin.
 */
export function requestOrigin(request: Request): string {
  if (SELF_HOSTED) {
    const origin = siteOrigin();
    if (origin) return origin;
  }
  return new URL(request.url).origin;
}
