/**
 * Rules for the two word lists, kept pure so they can be tested.
 *
 * `banned_words` is matched as a whole word (plus a plural "s"), any case, by
 * public._has_banned_word, which builds a regular expression from each word.
 * A character with meaning in a regular expression would break that check for
 * every post, so only letters, digits, spaces, apostrophes and hyphens pass.
 *
 * `club_blocked_terms` is matched by private.club_uses_blocked_term with LIKE
 * and text search on lower-case words, so only letters, digits and spaces pass.
 */

export const CLUB_MATCHES = ["exact", "word", "contains"] as const;
export const CLUB_KINDS = ["reserved", "blocked"] as const;
export type ClubMatch = (typeof CLUB_MATCHES)[number];
export type ClubKind = (typeof CLUB_KINDS)[number];

export function normalizeBannedWord(raw: unknown): string | null {
  const word = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return /^[a-z0-9][a-z0-9' -]{0,38}[a-z0-9]$/.test(word) ? word : null;
}

export function normalizeClubTerm(raw: unknown): string | null {
  const term = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return /^[a-z0-9][a-z0-9 ]{0,46}[a-z0-9]$/.test(term) ? term : null;
}

/** "f•••••" — enough to recognise a word without printing a slur across the page. */
export function maskWord(word: string): string {
  return word.length <= 1 ? "•" : word[0] + "•".repeat(Math.min(word.length - 1, 12));
}

export const MATCH_HELP: Record<ClubMatch, string> = {
  exact: "the whole name",
  word: "a whole word in it",
  contains: "anywhere in it",
};

export const KIND_HELP: Record<ClubKind, string> = {
  reserved: "club names only",
  blocked: "club names and descriptions",
};
