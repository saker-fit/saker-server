import { ALL_CONSENT_DOMAINS, type ConsentDomain } from "./catalog";
import { isProviderId, providerInfo, type ProviderId } from "./providers/types";

/**
 * The athlete's model key lives only in this browser: localStorage when they
 * choose "Remember on this device", otherwise sessionStorage for this tab.
 * Nothing here is ever sent to Saker. Saker Pro ("saker") has no key: its
 * settings hold an empty key and one of the two Saker Pro models.
 */
export interface AssistantSettings {
  provider: ProviderId;
  model: string;
  key: string;
  remember: boolean;
}
export interface AssistantConsent {
  provider: ProviderId;
  domains: ConsentDomain[];
  acceptedAt: string;
}

export const SETTINGS_STORAGE_KEY = "saker.assistant.settings.v1";
export const CONSENT_STORAGE_KEY = "saker.assistant.consent.v1";
export const SETTINGS_CHANGED_EVENT = "saker-assistant-settings";
const MAX_KEY_LENGTH = 512;

function storage(kind: "local" | "session"): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}
function read(kind: "local" | "session", name: string): unknown {
  try {
    const raw = storage(kind)?.getItem(name);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}
function write(kind: "local" | "session", name: string, value: unknown) {
  storage(kind)?.setItem(name, JSON.stringify(value));
}
function remove(name: string) {
  for (const kind of ["local", "session"] as const) {
    try {
      storage(kind)?.removeItem(name);
    } catch {
      /* Storage can be blocked. */
    }
  }
}
function announce() {
  try {
    window.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
  } catch {
    /* No window during SSR. */
  }
}

export function validKey(value: string) {
  const key = value.trim();
  return key.length >= 8 && key.length <= MAX_KEY_LENGTH && /^[\x21-\x7e]+$/.test(key);
}
export function validModel(value: string) {
  return /^[A-Za-z0-9._:/-]{1,100}$/.test(value.trim());
}

/** Saker Pro takes no key and only its own models; every other provider needs a key. */
function validFor(provider: ProviderId, key: string, model: string) {
  if (provider === "saker") return key === "" && providerInfo("saker").models.includes(model);
  return validKey(key) && validModel(model);
}

/** OpenAI models this page once suggested, or their siblings, that OpenAI has shut down (gpt-4.1: on January 14, 2027). */
const RETIRED_OPENAI_MODEL = /^(gpt-5|gpt-5-mini|gpt-5-nano|gpt-5-pro|gpt-4\.1)(-\d{4}-\d{2}-\d{2})?$/;

function parseSettings(value: unknown, remember: boolean): AssistantSettings | null {
  const record = value as Partial<AssistantSettings> | null;
  if (!record || !isProviderId(record.provider) || typeof record.key !== "string") return null;
  const provider = record.provider;
  const model =
    typeof record.model === "string" && validModel(record.model) && !(provider === "openai" && RETIRED_OPENAI_MODEL.test(record.model))
      ? record.model
      : providerInfo(provider).defaultModel;
  if (provider === "saker") {
    if (record.key !== "") return null;
    return { provider, model: providerInfo(provider).models.includes(model) ? model : providerInfo(provider).defaultModel, key: "", remember };
  }
  if (!validKey(record.key)) return null;
  return { provider, model, key: record.key, remember };
}

export function loadAssistantSettings(): AssistantSettings | null {
  return (
    parseSettings(read("local", SETTINGS_STORAGE_KEY), true) ??
    parseSettings(read("session", SETTINGS_STORAGE_KEY), false)
  );
}

export function saveAssistantSettings(settings: AssistantSettings): AssistantSettings {
  const value = {
    provider: settings.provider,
    model: settings.model.trim(),
    key: settings.key.trim(),
  };
  if (!isProviderId(value.provider) || !validFor(value.provider, value.key, value.model))
    throw new Error("Invalid assistant settings");
  const previous = loadAssistantSettings();
  // Keep exactly one copy: switching to session-only erases the device copy.
  remove(SETTINGS_STORAGE_KEY);
  write(settings.remember ? "local" : "session", SETTINGS_STORAGE_KEY, value);
  if (previous && previous.provider !== value.provider) remove(CONSENT_STORAGE_KEY);
  announce();
  return { ...value, remember: settings.remember };
}

export function clearAssistantSettings() {
  remove(SETTINGS_STORAGE_KEY);
  remove(CONSENT_STORAGE_KEY);
  announce();
}

export function loadAssistantConsent(provider: ProviderId): AssistantConsent | null {
  for (const kind of ["local", "session"] as const) {
    const record = read(kind, CONSENT_STORAGE_KEY) as Partial<AssistantConsent> | null;
    if (
      record &&
      record.provider === provider &&
      Array.isArray(record.domains) &&
      typeof record.acceptedAt === "string"
    )
      return {
        provider,
        domains: record.domains.filter((domain): domain is ConsentDomain => ALL_CONSENT_DOMAINS.includes(domain)),
        acceptedAt: record.acceptedAt,
      };
  }
  return null;
}

export function saveAssistantConsent(provider: ProviderId, domains: readonly ConsentDomain[], remember: boolean): AssistantConsent {
  const consent = {
    provider,
    domains: ALL_CONSENT_DOMAINS.filter((domain) => domains.includes(domain)),
    acceptedAt: new Date().toISOString(),
  };
  remove(CONSENT_STORAGE_KEY);
  write(remember ? "local" : "session", CONSENT_STORAGE_KEY, consent);
  return consent;
}
