"use client";

// The password typed on the create-account form, handed to the code page that
// follows it in the same tab. Kept in this page's memory only: never in
// storage, a cookie, the URL or a log. A reload or a new tab loses it, and the
// code page then asks for the password.
const HOLD_MS = 10 * 60_000;

let held: { email: string; password: string } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

const sameAddress = (value: string) => value.trim().toLowerCase();

export function holdTypedPassword(email: string, password: string): void {
  clearTypedPassword();
  if (typeof window === "undefined" || !email.trim() || !password) return;
  held = { email: sameAddress(email), password };
  timer = setTimeout(clearTypedPassword, HOLD_MS);
}

/** The password typed for this address, if it is still held. */
export function typedPasswordFor(email: string): string | null {
  return held && held.email === sameAddress(email) ? held.password : null;
}

export function clearTypedPassword(): void {
  held = null;
  if (timer) clearTimeout(timer);
  timer = null;
}
