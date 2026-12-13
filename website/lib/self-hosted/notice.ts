/** What the server's operator tells people, from its discovery document. */
export interface ServerNotice {
  operatorName: string;
  privacyNotice: string;
  supportContact: string;
}

const MAX_TEXT = 500;

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_TEXT) : null;
}

/** Reads the notice out of a `/.well-known/saker` document; null when it has none. */
export function parseServerNotice(document: unknown): ServerNotice | null {
  if (!document || typeof document !== "object") return null;
  const setup = (document as { account_setup?: unknown }).account_setup;
  if (!setup || typeof setup !== "object") return null;
  const fields = setup as Record<string, unknown>;
  const operatorName = text(fields.operator_name);
  const privacyNotice = text(fields.privacy_notice);
  const supportContact = text(fields.support_contact);
  if (!operatorName || !privacyNotice || !supportContact) return null;
  return { operatorName, privacyNotice, supportContact };
}

/** A contact as a link when it is an email address or an https address; otherwise plain text. */
export function contactHref(contact: string): string | null {
  if (/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(contact)) return `mailto:${contact}`;
  try {
    const url = new URL(contact);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
