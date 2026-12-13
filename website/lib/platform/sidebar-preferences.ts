export const platformSidebarCollapsedPreferenceName = "saker-platform.sidebar-collapsed.v1";
export const platformSidebarCollapsedCookieMaxAgeSeconds = 60 * 60 * 24 * 365;

export function parsePlatformSidebarCollapsed(raw: string | null | undefined) {
  if (raw === "true") {
    return true;
  }

  if (raw === "false") {
    return false;
  }

  return null;
}
