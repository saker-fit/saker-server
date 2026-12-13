/**
 * Removes everything the assistant keeps in this browser: saved conversations
 * (which hold health data the athlete shared with their model provider), the
 * model key and the data-sharing consent. Run on sign-out and after account
 * deletion so the next person at a shared computer finds none of it.
 */
export const ASSISTANT_STORAGE_PREFIX = "saker.assistant.";

export function clearAssistantBrowserData() {
  if (typeof window === "undefined") return;
  for (const name of ["localStorage", "sessionStorage"] as const) {
    let store: Storage;
    try {
      store = window[name];
    } catch {
      continue; // Storage can be blocked.
    }
    try {
      const keys: string[] = [];
      for (let index = 0; index < store.length; index += 1) {
        const key = store.key(index);
        if (key?.startsWith(ASSISTANT_STORAGE_PREFIX)) keys.push(key);
      }
      for (const key of keys) store.removeItem(key);
    } catch {
      /* Storage can be blocked. */
    }
  }
}
