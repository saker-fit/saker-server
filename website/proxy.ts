import { type NextRequest, NextResponse } from "next/server";

import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import {
  DEFAULT_ARENA_ORIGIN,
  NONCE_HEADER,
  buildArenaContentSecurityPolicy,
  buildContentSecurityPolicy,
  buildStaticSecurityHeaders,
  shouldServeAppDashboard,
  isBuilderHost,
  isArenaPath,
  isBuilderPath,
  shouldApplyDocumentCsp,
} from "@/lib/security/policy.mjs";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import { selfHostedRouteFor } from "@/lib/self-hosted.mjs";
import { updateSession } from "@/lib/supabase/server";

const arenaOrigin =
  process.env.SAKER_ARENA_ORIGIN?.replace(/\/$/, "") || DEFAULT_ARENA_ORIGIN;

function createNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";

  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });

  return btoa(binary);
}

export async function proxy(request: NextRequest) {
  // A self-hosted server leaves out what only Saker Cloud can run.
  const selfHostedRoute = selfHostedRouteFor(request.nextUrl.pathname);
  if (selfHostedRoute?.kind === "redirect") {
    // Next.js sends this as a relative address, so the public address the
    // server's gateway serves stays in the browser.
    const target = request.nextUrl.clone();
    target.pathname = selfHostedRoute.to;
    target.search = "";
    return NextResponse.redirect(target);
  }
  const missingRequest = selfHostedRoute?.kind === "missing";
  if (missingRequest && request.nextUrl.pathname === "/mcp") {
    return new NextResponse(null, { status: 404 });
  }

  if (request.nextUrl.pathname === "/mcp" || request.nextUrl.pathname.startsWith("/.well-known/")) {
    return NextResponse.next();
  }

  const isProduction = process.env.NODE_ENV === "production";
  // When Arena is hidden, /arena is an ordinary unmatched route: it gets the
  // normal document CSP and renders the site's 404 (next.config.mjs drops the
  // rewrite to the Arena app).
  const arenaRequest = isArenaEnabled() && isArenaPath(request.nextUrl.pathname);
  const builderRequest =
    isBuilderPath(request.nextUrl.pathname) ||
    isBuilderHost(request.headers.get("host"));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(
    CURRENT_PATH_HEADER,
    getCurrentRequestPath(`${request.nextUrl.pathname}${request.nextUrl.search}`, "/ops"),
  );
  const appDashboardRequest = shouldServeAppDashboard({
    host: request.headers.get("host"),
    pathname: request.nextUrl.pathname,
  });

  const shouldApplyCsp = shouldApplyDocumentCsp({
    method: request.method,
    accept: request.headers.get("accept"),
    secFetchDest: request.headers.get("sec-fetch-dest"),
    pathname: request.nextUrl.pathname,
  });

  if (shouldApplyCsp) {
    if (arenaRequest) {
      requestHeaders.set(
        "Content-Security-Policy",
        buildArenaContentSecurityPolicy({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          isProduction,
          arenaOrigin,
          arenaRealtimeOrigin: process.env.SAKER_ARENA_REALTIME_ORIGIN,
        }),
      );
    } else {
      const nonce = createNonce();
      requestHeaders.set(NONCE_HEADER, nonce);
      requestHeaders.set(
        "Content-Security-Policy",
        buildContentSecurityPolicy({
          nonce,
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          isProduction,
          allowStyleAttributes: builderRequest,
        }),
      );
    }
  }

  const rewritePath = missingRequest
    ? // No page has this path, so the site's own 404 page answers.
      "/_saker-not-on-this-server"
    : appDashboardRequest
      ? "/dashboard"
      : null;
  const response = await updateSession(
    request,
    requestHeaders,
    rewritePath
      ? (forwardedHeaders) => {
          const rewriteUrl = request.nextUrl.clone();
          rewriteUrl.pathname = rewritePath;
          return NextResponse.rewrite(rewriteUrl, {
            request: {
              headers: forwardedHeaders,
            },
          });
        }
      : undefined,
  );

  buildStaticSecurityHeaders({
    isProduction,
    allowBluetooth: arenaRequest,
  }).forEach(({ key, value }) => {
    response.headers.set(key, value);
  });
  if (request.nextUrl.pathname.startsWith("/auth/")) {
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Cache-Control", "private, no-store");
  }

  if (shouldApplyCsp) {
    if (arenaRequest) {
      response.headers.set(
        "Content-Security-Policy",
        buildArenaContentSecurityPolicy({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          isProduction,
          arenaOrigin,
          arenaRealtimeOrigin: process.env.SAKER_ARENA_REALTIME_ORIGIN,
        }),
      );
    } else {
      const nonce = requestHeaders.get(NONCE_HEADER);
      if (nonce) {
        response.headers.set(
          "Content-Security-Policy",
          buildContentSecurityPolicy({
            nonce,
            supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
            isProduction,
            allowStyleAttributes: builderRequest,
          }),
        );
      }
    }
  }

  return response;
}

// Skip only real static locations: build output, image optimisation, files in
// public/ (under /media/), the root metadata files, and the Arena app's own
// build output when Arena is proxied. Never skip by file extension alone: a
// dynamic page requested as /share/event/x.js would otherwise render without
// the document CSP.
export const config = {
  matcher: [
    "/((?!_next/static/|_next/image|media/|arena/_next/|favicon\\.ico$|icon\\.png$|apple-icon\\.png$|opengraph-image\\.png$|twitter-image\\.png$|robots\\.txt$|sitemap\\.xml$|manifest\\.webmanifest$|\\.well-known/).*)",
  ],
};
