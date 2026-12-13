import { SELF_HOSTED } from "../self-hosted.mjs";

export const NONCE_HEADER = "x-nonce";
const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
export const DEFAULT_ARENA_ORIGIN = "https://saker-connect.vercel.app";
// The website assistant calls the athlete's chosen model provider directly
// from the browser with their own key: exactly these API origins.
export const AI_PROVIDER_ORIGINS = Object.freeze([
  "https://api.openai.com",
  "https://api.anthropic.com",
  "https://generativelanguage.googleapis.com",
]);
// The Saker API (sakerpro-android server/saker-api). Saker Pro's built-in AI is
// called from the browser with the athlete's own session (POST /v1/ai/messages);
// the route answers CORS only for saker.fit and app.saker.fit. A self-hosted
// server's site is on the same origin as its own Saker API and names it here.
export const SAKER_API_ORIGIN =
  getUrlOrigin(process.env.NEXT_PUBLIC_SAKER_API_ORIGIN) ?? "https://api.saker.fit";

// A self-hosted server's own address. Its site may be a local trial over
// plain http, and its domain is the operator's, not saker.fit.
const SELF_HOSTED_SITE_ORIGIN = SELF_HOSTED
  ? getUrlOrigin(process.env.NEXT_PUBLIC_SITE_URL)
  : null;

/** Whether pages ask the browser to upgrade plain http requests to https. */
function upgradesInsecureRequests(isProduction) {
  if (!isProduction) return false;
  return !SELF_HOSTED || SELF_HOSTED_SITE_ORIGIN?.startsWith("https:") === true;
}

function dedupe(values) {
  return Array.from(new Set(values.filter(Boolean)));
}

/**
 * Pages that get Cross-Origin-Opener-Policy: same-origin. Not site-wide: an
 * assistant may open the OAuth flow (/oauth, /login, sign-up, email
 * verification, onboarding) in a popup and needs its opener back on its own
 * callback page, which COOP would sever. These pages are never in that chain.
 */
export const OPENER_ISOLATED_SOURCES = Object.freeze([
  "/ops",
  "/ops/:path*",
  "/settings",
  "/settings/:path*",
  "/delete-account",
  "/delete-account/:path*",
  "/assistant",
  "/assistant/:path*",
]);
export const OPENER_ISOLATION_HEADERS = Object.freeze([
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
]);

/** Cross-Origin-Resource-Policy for the site's own API responses. */
export const API_RESOURCE_HEADERS = Object.freeze([
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
]);

export function getUrlOrigin(urlValue) {
  if (!urlValue) {
    return null;
  }

  try {
    return new URL(urlValue.trim()).origin;
  } catch {
    return null;
  }
}

export function isArenaPath(pathname) {
  return pathname === "/arena" || pathname.startsWith("/arena/");
}

export function isBuilderPath(pathname) {
  return pathname === "/builder" || pathname.startsWith("/builder/");
}

export function isBuilderHost(host) {
  return host?.split(":")[0].toLowerCase() === "builder.saker.fit";
}

export function isAppHost(host) {
  // A self-hosted server's site is only the logged-in product.
  if (SELF_HOSTED) return true;
  return host?.split(":")[0].toLowerCase() === "app.saker.fit";
}

export function shouldServeAppDashboard({ host, pathname }) {
  return isAppHost(host) && pathname === "/";
}

export function getSupabaseOrigins(supabaseUrl) {
  if (!supabaseUrl) {
    return {
      httpsOrigin: null,
      websocketOrigin: null,
    };
  }

  try {
    const url = new URL(supabaseUrl);
    const websocketProtocol = url.protocol === "https:" ? "wss:" : "ws:";

    return {
      httpsOrigin: url.origin,
      websocketOrigin: `${websocketProtocol}//${url.host}`,
    };
  } catch {
    return {
      httpsOrigin: null,
      websocketOrigin: null,
    };
  }
}

export function buildStaticSecurityHeaders({ isProduction, allowBluetooth = false }) {
  const headers = [
    {
      key: "Permissions-Policy",
      value: `camera=(), microphone=(), geolocation=(), bluetooth=${
        allowBluetooth ? "(self)" : "()"
      }`,
    },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
  ];

  if (isProduction && SELF_HOSTED) {
    // The operator's domain: HTTPS for this host only, never its
    // subdomains or the preload list, which the operator must choose.
    if (SELF_HOSTED_SITE_ORIGIN?.startsWith("https:")) {
      headers.push({ key: "Strict-Transport-Security", value: "max-age=31536000" });
    }
  } else if (isProduction) {
    headers.push({
      key: "Strict-Transport-Security",
      // Two years with preload, as hstspreload.org requires. Every saker.fit
      // subdomain must stay HTTPS-only.
      value: "max-age=63072000; includeSubDomains; preload",
    });
  }

  return headers;
}

export function buildArenaContentSecurityPolicy({
  supabaseUrl,
  isProduction,
  arenaOrigin = null,
  arenaRealtimeOrigin = null,
}) {
  const { httpsOrigin, websocketOrigin } = getSupabaseOrigins(supabaseUrl);
  const connectSrc = dedupe([
    "'self'",
    "blob:",
    httpsOrigin,
    websocketOrigin,
    getUrlOrigin(arenaOrigin),
    getUrlOrigin(arenaRealtimeOrigin),
    isProduction ? null : "ws:",
  ]);

  const directives = [
    `default-src 'self'`,
    `script-src 'self'`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob:`,
    `font-src 'self' data:`,
    `connect-src ${connectSrc.join(" ")}`,
    `worker-src 'self' blob:`,
    `manifest-src 'self'`,
    `media-src 'self' blob:`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    // Violations are posted to this origin; see app/api/csp-report.
    `report-uri ${CSP_REPORT_PATH}`,
  ];

  if (upgradesInsecureRequests(isProduction)) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

export function shouldApplyDocumentCsp({
  method,
  accept,
  secFetchDest,
  pathname,
}) {
  if (pathname && pathname.startsWith("/.well-known/")) {
    return false;
  }

  if (secFetchDest === "document") {
    return true;
  }

  if (!accept) {
    return method === "GET" || method === "HEAD";
  }

  return accept.includes("text/html");
}

export const CSP_REPORT_PATH = "/api/csp-report";

export function buildContentSecurityPolicy({
  nonce,
  supabaseUrl,
  isProduction,
  allowStyleAttributes = false,
}) {
  const { httpsOrigin, websocketOrigin } = getSupabaseOrigins(supabaseUrl);
  const connectSrc = dedupe([
    "'self'",
    httpsOrigin,
    websocketOrigin,
    // Every app document: the Assistant and Builder are reached by client-side
    // navigation (sidebar, command palette, links from any page, including
    // public ones on the same host), which keeps the CSP of the page the
    // athlete first loaded. Narrowing these to the Assistant needs the
    // provider calls proxied or the Assistant loaded as a full document.
    ...AI_PROVIDER_ORIGINS,
    SAKER_API_ORIGIN,
    isProduction ? null : "ws:",
  ]);
  const imgSrc = dedupe([
    "'self'",
    "data:",
    "blob:",
    httpsOrigin,
  ]);
  // Cloudflare Turnstile (Supabase Auth CAPTCHA) loads its script and
  // challenge iframe from this origin; the host is a fallback for browsers
  // without strict-dynamic.
  const scriptSrc = dedupe([
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    isProduction ? null : "'unsafe-eval'",
    TURNSTILE_ORIGIN,
  ]);
  const styleSrc = dedupe([
    "'self'",
    `'nonce-${nonce}'`,
  ]);

  const directives = [
    `default-src 'self'`,
    `script-src ${scriptSrc.join(" ")}`,
    `style-src ${styleSrc.join(" ")}`,
    // React's streamed Suspense wrappers emit this exact harmless attribute.
    // Permit its hash only; authored attributes still require Builder's policy.
    allowStyleAttributes ? `style-src-attr 'unsafe-inline'` : `style-src-attr 'unsafe-hashes' 'sha256-aqNNdDLnnrDOnTNdkJpYlAxKVJtLt9CtFLklmInuUAE='`,
    `img-src ${imgSrc.join(" ")}`,
    `font-src 'self' data:`,
    `connect-src ${connectSrc.join(" ")}`,
    `worker-src 'self'`,
    `frame-src ${TURNSTILE_ORIGIN}`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    // Violations are posted to this origin; see app/api/csp-report.
    `report-uri ${CSP_REPORT_PATH}`,
  ];

  if (upgradesInsecureRequests(isProduction)) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.filter(Boolean).join("; ");
}
