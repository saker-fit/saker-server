export const OPS_PAGE_SIZE = 50;
export function opsPage(value: unknown) {
  const page = typeof value === "string" && /^\d{1,7}$/.test(value) ? Number(value) : typeof value === "number" ? value : 1;
  return Number.isSafeInteger(page) && page >= 1 && page <= 1000000 ? page : 1;
}
export function opsPageRange(value: unknown): [number, number] {
  const from = (opsPage(value) - 1) * OPS_PAGE_SIZE;
  return [from, from + OPS_PAGE_SIZE]; // One lookahead row determines whether Next exists.
}
export function opsPageHref(path: string, params: Record<string, string | string[] | undefined>, page: number) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === "page") continue;
    for (const entry of typeof value === "string" ? [value] : value ?? []) if (entry) search.append(key, entry);
  }
  search.set("page", String(opsPage(page)));
  return path + "?" + search;
}
