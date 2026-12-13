export function parseHttpsUrl(value: string) {
  const normalized = value.trim();
  if (!normalized) {
    return null;
  }

  try {
    const url = new URL(normalized);
    if (url.protocol !== "https:") {
      return null;
    }

    return url;
  } catch {
    return null;
  }
}

export function isHttpsUrl(value: string) {
  return parseHttpsUrl(value) !== null;
}
