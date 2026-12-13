const BADGE_STORAGE_MARKER = "/storage/v1/object/public/event-badges/";

export function isHostedBadgeUrl(url: string) {
  return url.includes(BADGE_STORAGE_MARKER);
}

export function extractHostedBadgeStoragePath(url: string) {
  const idx = url.indexOf(BADGE_STORAGE_MARKER);
  if (idx < 0) return null;

  const raw = url.slice(idx + BADGE_STORAGE_MARKER.length);
  const [path] = raw.split("?");
  if (!path) return null;

  return decodeURIComponent(path);
}

export function resolveStoredBadgeAsset(url: string | null) {
  if (!url) {
    return {
      kind: "missing" as const,
      storagePath: null,
    };
  }

  const storagePath = extractHostedBadgeStoragePath(url);
  if (!storagePath) {
    return {
      kind: "external" as const,
      storagePath: null,
    };
  }

  return {
    kind: "hosted" as const,
    storagePath,
  };
}
