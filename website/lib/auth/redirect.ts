const INTERNAL_REDIRECT_ORIGIN = "https://saker.fit";
export const CURRENT_PATH_HEADER = "x-saker-current-path";
export const SIGNED_OUT_QUERY_PARAM = "signed_out";
export const AUTH_MODE_QUERY_PARAM = "mode";
export const CREATE_ACCOUNT_MODE = "create";
export const EXISTING_ACCOUNT_QUERY_PARAM = "existing";
export const VERIFY_CODE_PATH = "/auth/verify-code";

function hasUnsafeBackslash(value: string) {
  return value.includes("\\") || /%5c/i.test(value);
}

export function normalizeInternalRedirectPath(
  rawValue: FormDataEntryValue | string | null | undefined,
  fallbackPath = "/ops",
) {
  const value = String(rawValue ?? "").trim();
  if (!value) return fallbackPath;
  if (hasUnsafeBackslash(value)) return fallbackPath;
  if (!value.startsWith("/")) return fallbackPath;
  if (value.startsWith("//")) return fallbackPath;

  try {
    const url = new URL(value, INTERNAL_REDIRECT_ORIGIN);
    if (url.origin !== INTERNAL_REDIRECT_ORIGIN) {
      return fallbackPath;
    }
    // Removing dot segments can leave "//host" ("/.//host"), which a browser
    // reads as another site.
    if (url.pathname.startsWith("//")) return fallbackPath;

    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallbackPath;
  }
}

export function buildLoginUrl(nextPath: FormDataEntryValue | string | null | undefined) {
  const params = new URLSearchParams({
    next: normalizeInternalRedirectPath(nextPath),
  });

  return `/login?${params.toString()}`;
}

export function buildCreateAccountUrl(
  nextPath: FormDataEntryValue | string | null | undefined,
) {
  const params = new URLSearchParams({
    next: normalizeInternalRedirectPath(nextPath),
    [AUTH_MODE_QUERY_PARAM]: CREATE_ACCOUNT_MODE,
  });

  return `/login?${params.toString()}`;
}

/** The sign-up code page; the pending address travels in an HttpOnly cookie, never the URL. */
export function buildVerifyCodeUrl(nextPath: FormDataEntryValue | string | null | undefined) {
  const params = new URLSearchParams({ next: normalizeInternalRedirectPath(nextPath, "/dashboard") });
  return `${VERIFY_CODE_PATH}?${params.toString()}`;
}

export function buildSignedOutRedirectPath(nextPath: string) {
  const normalizedPath = normalizeInternalRedirectPath(nextPath, "/");
  const url = new URL(normalizedPath, INTERNAL_REDIRECT_ORIGIN);
  url.searchParams.set(SIGNED_OUT_QUERY_PARAM, "1");
  return `${url.pathname}${url.search}${url.hash}`;
}

export function getCurrentRequestPath(
  rawValue: string | null | undefined,
  fallbackPath = "/ops",
) {
  return normalizeInternalRedirectPath(rawValue, fallbackPath);
}
