function envFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw == null) {
    return fallback;
  }

  return raw === "1" || raw.toLowerCase() === "true" || raw.toLowerCase() === "yes";
}

export function isCanonicalTemplateReadEnabled(): boolean {
  return envFlag(process.env.NEXT_PUBLIC_SAKER_CANONICAL_TEMPLATE_READ, true);
}
