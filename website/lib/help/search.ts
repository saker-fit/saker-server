export type HelpEntry = { slug: string; category: string; title: string; summary: string; text: string };

const words = (value: string) => value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Articles that have every word typed (the last may be half typed). Title matches come first. */
export function searchHelp<T extends HelpEntry>(entries: T[], query: string): T[] {
  const wanted = words(query);
  if (wanted.length === 0) return entries;
  const score = (entry: T) => {
    const title = words(entry.title);
    const all = words(entry.text);
    let total = 0;
    for (const word of wanted) {
      if (title.some((item) => item.startsWith(word))) total += 3;
      else if (all.some((item) => item.startsWith(word))) total += 1;
      else return 0;
    }
    return total;
  };
  return entries
    .map((entry) => ({ entry, score: score(entry) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.entry);
}
