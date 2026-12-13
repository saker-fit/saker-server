import { trustedIngressKey } from "../connect-ai/ingress.ts";

/** Who to count an unauthenticated report against: the caller's address on Vercel, one shared bucket elsewhere. */
export function reportSource(request: Request): string {
  try {
    return trustedIngressKey(request) ?? "source:local";
  } catch {
    return "source:unknown";
  }
}
