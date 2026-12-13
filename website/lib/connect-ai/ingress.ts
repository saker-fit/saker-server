import { createHash } from "node:crypto";
import { isIP } from "node:net";

/** Vercel overwrites this header; never trust caller-controlled forwarding elsewhere. */
export function trustedIngressKey(request: Request, vercel = process.env.VERCEL === "1") {
  if (!vercel) return null;
  const ip = request.headers.get("x-vercel-forwarded-for")?.trim() ?? "";
  if (!isIP(ip)) throw new Error("Trusted ingress identity unavailable");
  return "source:" + createHash("sha256").update(ip).digest("hex");
}
