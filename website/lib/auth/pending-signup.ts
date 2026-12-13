import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

import { EMAIL_PATTERN, MAX_EMAIL_LENGTH } from "@/lib/auth/auth-messages";

// A sign-up waiting for its emailed 6-digit code, kept in an HttpOnly cookie
// so the code page survives a reload (the app keeps the same thing in local
// storage). It holds only the address and when the last code was sent; the
// code itself is the proof, so the cookie grants nothing on its own. It is
// signed (HMAC-SHA256) so the address cannot be swapped for someone else's
// to guess their code through this site.
export const PENDING_SIGNUP_COOKIE = "saker-pending-signup";
export const RESEND_COOLDOWN_SECONDS = 60;
// Matches the hosted email OTP expiry (one hour).
const PENDING_SIGNUP_MAX_AGE_SECONDS = 60 * 60;

export type PendingSignup = {
  email: string;
  /** Epoch milliseconds of the last code sent; 0 when no code was sent yet. */
  sentAt: number;
};

// Local development without the server key signs with a per-process key.
let developmentKey: Buffer | null = null;

function signingKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  const secret = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (secret) return createHmac("sha256", secret).update("saker.pending-signup.v1").digest();
  if (env.NODE_ENV === "production") return null;
  developmentKey ??= randomBytes(32);
  return developmentKey;
}

function signature(payload: string, key: Buffer): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function encodePendingSignup(value: PendingSignup, env?: Record<string, string | undefined>): string | null {
  const key = signingKey(env);
  if (!key) return null;
  const payload = Buffer.from(JSON.stringify({ e: value.email, s: value.sentAt }), "utf8").toString("base64url");
  return payload + "." + signature(payload, key);
}

export function decodePendingSignup(raw: string | undefined | null, env?: Record<string, string | undefined>): PendingSignup | null {
  if (!raw || raw.length > 1024) return null;
  const key = signingKey(env);
  if (!key) return null;
  const [payload, mac, extra] = raw.split(".");
  if (!payload || !mac || extra !== undefined) return null;
  const expected = Buffer.from(signature(payload, key));
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { e?: unknown; s?: unknown };
    if (typeof parsed.e !== "string" || typeof parsed.s !== "number" || !Number.isFinite(parsed.s)) return null;
    if (parsed.e.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(parsed.e)) return null;
    return { email: parsed.e, sentAt: Math.max(0, parsed.s) };
  } catch {
    return null;
  }
}

export async function readPendingSignup(): Promise<PendingSignup | null> {
  const store = await cookies();
  return decodePendingSignup(store.get(PENDING_SIGNUP_COOKIE)?.value);
}

/** Server Functions and Route Handlers only. */
export async function writePendingSignup(value: PendingSignup): Promise<void> {
  const store = await cookies();
  const encoded = encodePendingSignup(value);
  if (!encoded) {
    store.delete(PENDING_SIGNUP_COOKIE);
    return;
  }
  store.set(PENDING_SIGNUP_COOKIE, encoded, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PENDING_SIGNUP_MAX_AGE_SECONDS,
  });
}

/** Server Functions and Route Handlers only. */
export async function clearPendingSignup(): Promise<void> {
  const store = await cookies();
  store.delete(PENDING_SIGNUP_COOKIE);
}

/** Seconds left before another code may be requested. */
export function resendCooldownSeconds(pending: PendingSignup, now = Date.now()): number {
  if (!pending.sentAt) return 0;
  const elapsed = Math.floor((now - pending.sentAt) / 1000);
  return Math.min(RESEND_COOLDOWN_SECONDS, Math.max(0, RESEND_COOLDOWN_SECONDS - elapsed));
}
