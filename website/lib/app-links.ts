/** Android package that verifies https://saker.fit App Links (review and event links). */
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
