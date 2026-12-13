export function getSiteUrl() {
  return process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://saker.fit";
}

export function getAppUrl() {
  return process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || "https://app.saker.fit";
}

export function getBuilderUrl() {
  return process.env.NEXT_PUBLIC_BUILDER_URL?.replace(/\/$/, "") || "https://app.saker.fit/builder";
}
