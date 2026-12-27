import { createHash } from "node:crypto";

import { trustedIngressKey } from "../connect-ai/ingress.ts";
import { selfHostedVisitor } from "./self-hosted-visitor.ts";

/** Who to count an unauthenticated report against: the caller's address on Vercel and on a self-hosted server, one shared bucket elsewhere. */
export function reportSource(request: Request): string {
  try {
    const ingress = trustedIngressKey(request);
    if (ingress) return ingress;
    const visitor = selfHostedVisitor(request.headers);
    return visitor ? "source:" + createHash("sha256").update(visitor).digest("hex") : "source:local";
  } catch {
    return "source:unknown";
  }
}
