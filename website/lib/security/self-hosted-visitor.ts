import { isIP } from "node:net";

import { SELF_HOSTED } from "../self-hosted.mjs";

function isLocalHop(ip: string): boolean {
  const v4 = ip.toLowerCase().replace(/^::ffff:(?=\d+\.)/, "");
  if (isIP(v4) === 4) return /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(v4);
  return v4 === "::1" || /^f[cd]/.test(v4);
}

/**
 * The visitor's address chain on a self-hosted server, where the website is
 * reached only through the server's own gateway, which writes this header.
 * Null anywhere else: on Saker Cloud the header is the caller's to choose.
 */
export function selfHostedForwardedFor(headers: Headers, selfHosted = SELF_HOSTED): string | null {
  if (!selfHosted) return null;
  const chain = (headers.get("x-forwarded-for") ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  if (!chain.length || chain.length > 20 || chain.some((ip) => !isIP(ip))) return null;
  return chain.join(", ");
}

/** The nearest address in that chain that is not one of the server's own hops; IPv6 by its /64 network. */
export function selfHostedVisitor(headers: Headers, selfHosted = SELF_HOSTED): string | null {
  const chain = selfHostedForwardedFor(headers, selfHosted)?.split(", ") ?? [];
  // The gateway sends one address, the visitor's, which may be on the home network.
  const ip = chain.length === 1 ? chain[0] : chain.reverse().find((hop) => !isLocalHop(hop));
  if (!ip) return null;
  if (isIP(ip) === 4) return ip;
  // The URL parser writes every IPv6 address in one short form.
  const short = new URL(`http://[${ip.split("%")[0]}]/`).hostname.slice(1, -1);
  const [head, tail] = short.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).join(":")}::/64`;
}
