// The website as served by a self-hosted Saker server (the community kit in
// sakerpro-android server/community). The kit builds this site with
// NEXT_PUBLIC_SAKER_SELF_HOSTED=true and its own addresses; Saker Cloud
// (saker.fit) never sets it.
//
// On a self-hosted server the whole site is the logged-in product, the same
// as app.saker.fit, and the parts that only Saker Cloud can run are left out:
// the marketing pages, Saker Pro sales, the Cloud-only admin pages, Arena, Connect AI
// (assistant sign-in through saker.fit) and Saker Cloud's legal pages, whose
// place is taken by the operator's own notice on /about-server.

/** Whether this build is a self-hosted server's website. Inlined at build time. */
export const SELF_HOSTED = process.env.NEXT_PUBLIC_SAKER_SELF_HOSTED?.trim() === "true";

export function isSelfHosted() {
  return SELF_HOSTED;
}

/** Where /ops leads on a self-hosted server. */
export const SELF_HOSTED_OPS_HOME = "/ops/reports";

/** The page with the operator's name, privacy notice and contact. */
export const ABOUT_SERVER_PATH = "/about-server";

// Saker Cloud's marketing pages. On a self-hosted server they lead home.
const HOME_PREFIXES = Object.freeze([
  "/start",
  "/blog",
  "/pro",
  "/calculators",
  "/help",
  "/changelog",
  "/self-host",
]);

// Saker Cloud's own policies and support. The operator's notice replaces them.
const POLICY_PATHS = Object.freeze([
  "/privacy-policy",
  "/terms-of-service",
  "/refund-policy",
  "/support",
  "/account-deletion",
]);

// Features that need Saker Cloud: the admin pages for Saker Cloud's own
// catalogues and services, Arena, and Connect AI (assistants sign in through
// saker.fit as the authorization server).
const MISSING_PREFIXES = Object.freeze([
  "/ops/flagged-foods",
  "/ops/submitted-foods",
  "/ops/challenges",
  "/ops/races",
  "/ops/medals",
  "/ops/health",
  "/ops/design",
  "/ops/arena",
  "/api/ops",
  "/arena",
  "/mcp",
  "/oauth",
  "/connect-ai",
  "/api/connect-ai",
]);

function under(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * What a self-hosted server does with a request for this path:
 * `{ kind: "redirect", to }`, `{ kind: "missing" }` (the site's 404 page) or
 * null for an ordinary page. Always null on Saker Cloud.
 */
export function selfHostedRouteFor(pathname, selfHosted = SELF_HOSTED) {
  if (!selfHosted || typeof pathname !== "string") return null;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (HOME_PREFIXES.some((prefix) => under(path, prefix))) {
    return { kind: "redirect", to: "/" };
  }
  // The rest of the admin area (reports, word filter, accounts, other servers,
  // audit log and two-step verification) serves the server's operator, who
  // gets the admin role with the kit's ./users.sh admin EMAIL. Its "Today"
  // page is about Saker Cloud's services, so it opens the reports instead.
  if (path === "/ops") {
    return { kind: "redirect", to: SELF_HOSTED_OPS_HOME };
  }
  if (POLICY_PATHS.includes(path)) {
    return { kind: "redirect", to: ABOUT_SERVER_PATH };
  }
  if (MISSING_PREFIXES.some((prefix) => under(path, prefix))) {
    return { kind: "missing" };
  }
  return null;
}
