/** Android package that verifies https://saker.fit App Links (review, event and recipe links). */
export const ANDROID_PACKAGE = "com.sakerpro.saker_pro";

/**
 * Some apps open links in an in-app browser tab that never hands off to App
 * Links. On Android this gives one tap into the Saker app, pinned to its
 * package; without the app, Chrome falls back to the same page.
 */
export function androidAppIntent(href: string) {
  const url = new URL(href);
  return "intent://" + url.host + url.pathname + url.search +
    "#Intent;scheme=https;package=" + ANDROID_PACKAGE +
    ";S.browser_fallback_url=" + encodeURIComponent(url.href) + ";end";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Event links the app shares are https://saker.fit/event/<event instance uuid>. */
export function isEventInstanceId(value: string): boolean {
  return UUID.test(value);
}

const FINISH_CODE = /^[2-9A-HJ-NP-Z]{10}$/;

/**
 * A finish-line QR code is https://saker.fit/event/<kit uuid>?finish=<code>.
 * The same rule as the app's lib/models/race_day_kit.dart.
 */
export function isFinishCode(value: string | string[] | undefined): boolean {
  return typeof value === "string" && FINISH_CODE.test(value.toUpperCase());
}

const CLUB_CODE = /^[0-9A-F]{12}$/;
const SERVER_HOST =
  /^(?=.{1,253}(?::|$))(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?(?::[0-9]{1,5})?$/;

export type ClubInvite = {
  code: string;
  /** The club's server when it is not Saker Cloud, for example `fit.example.com`. */
  server: string | null;
};

/**
 * Club invites the app shares are https://saker.fit/club/<code>, with
 * ?server=<host> for a club on another Saker server. The same rules as the
 * app's lib/services/clubs/club_invite_link.dart; null for anything else.
 */
export function parseClubInvite(code: string, server?: string | string[]): ClubInvite | null {
  const normalized = code.toUpperCase();
  if (!CLUB_CODE.test(normalized)) return null;
  if (server === undefined) return { code: normalized, server: null };
  const host = typeof server === "string" ? server.toLowerCase() : "";
  if (!SERVER_HOST.test(host)) return null;
  return { code: normalized, server: host === "saker.fit" ? null : host };
}

/**
 * Recipe links are https://saker.fit/recipe/<32 hex digits>, or
 * https://saker.fit/recipe/server#<host>/<token> for a self-hosted server.
 */
export function isRecipeLinkPath(value: string): boolean {
  return value === "server" || /^[0-9a-f]{32}$/.test(value);
}

const INVITE_CODE = /^[A-HJ-NP-Z2-9]{8}$/;
const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * A self-hosted server's join link: https://saker.fit/join/<host>[/<invite code>],
 * printed by `./users.sh invite` on a Saker Community Server. Returns the
 * cleaned host (with an optional port) and code, or null when the link is not one.
 */
export function parseServerJoinLink(parts: string[]): { host: string; code: string | null } | null {
  if (parts.length < 1 || parts.length > 2) return null;
  const rawHost = decodeURIComponent(parts[0]).trim().toLowerCase();
  const match = /^([^:]+)(?::(\d{1,5}))?$/.exec(rawHost);
  if (!match) return null;
  const [, name, port] = match;
  const labels = name.split(".");
  if (labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null; // a bare IP address never works
  if (name === "saker.fit" || name === "www.saker.fit") return null;
  if (port && (Number(port) < 1 || Number(port) > 65535)) return null;
  let code: string | null = null;
  if (parts.length === 2) {
    code = decodeURIComponent(parts[1]).trim().toUpperCase();
    if (!INVITE_CODE.test(code)) return null;
  }
  return { host: port ? `${name}:${port}` : name, code };
}
