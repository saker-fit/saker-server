import { ActionButton, ActionForm } from "@/app/ops/_components/action-form";
import PageHeader, { inputClass } from "@/app/ops/_components/page-header";
import { Panel } from "@/app/ops/_components/status";
import { addBannedWordAction, addClubTermAction, removeBannedWordAction, removeClubTermAction } from "@/app/ops/word-filter/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { loadWordLists } from "@/lib/admin/word-filter";
import { CLUB_KINDS, CLUB_MATCHES, KIND_HELP, MATCH_HELP, maskWord } from "@/lib/admin/word-filter-model";

export const metadata = { title: "Word filter" };
export const dynamic = "force-dynamic";

export default async function WordFilterPage() {
  await requireAdminPage("/ops/word-filter");
  const lists = await loadWordLists();

  return (
    <>
      <PageHeader
        eyebrow="Moderation"
        title="Word filter"
        description="Words Saker refuses before anything is saved, so there is nothing to report afterwards. Changes apply at once, in the app and on the web, and never touch what was already posted."
      />

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title="Blocked everywhere" aside={lists.banned ? `${lists.banned.length} words` : undefined}>
          <p className="text-sm leading-6 text-slate-300">
            Refused in posts, comments, names, usernames, bios and food names, as a whole word in any case, with or without a plural
            &quot;s&quot;. Use it for slurs and abuse, not for ordinary words that can be rude.
          </p>
          <ActionForm action={addBannedWordAction} className="mt-4">
            <div className="flex gap-2">
              <label className="flex-1">
                <span className="sr-only">Word to block</span>
                <input name="word" required maxLength={40} autoComplete="off" placeholder="Word or short phrase" className={inputClass} />
              </label>
              <ActionButton tone="primary" label="Block" pendingLabel="Adding…" />
            </div>
          </ActionForm>
          {lists.banned === null ? (
            <p className="mt-4 text-sm text-red-300">The list could not be loaded. Reload to try again.</p>
          ) : (
            <details className="group mt-5">
              <summary className="cursor-pointer text-sm font-semibold text-primary hover:text-blue-400">
                Show the list (hidden by default; it is offensive)
              </summary>
              <ul className="mt-3 flex flex-wrap gap-2">
                {lists.banned.map((entry) => (
                  <li key={entry.id} className="flex items-center gap-1 rounded-full border border-border-dark bg-background-dark py-1 pl-3 pr-1 text-sm">
                    <span className="font-mono text-slate-200" title={entry.word}>
                      {maskWord(entry.word)}
                    </span>
                    <ActionForm action={removeBannedWordAction} hidden={{ id: String(entry.id) }}>
                      <button
                        type="submit"
                        aria-label={`Remove ${maskWord(entry.word)}`}
                        className="rounded-full px-2 text-slate-500 transition-colors hover:bg-red-500/20 hover:text-red-200"
                      >
                        ×
                      </button>
                    </ActionForm>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-slate-500">Hover a word to read it in full.</p>
            </details>
          )}
        </Panel>

        <Panel title="Club names" aside={lists.club ? `${lists.club.length} terms` : undefined}>
          <p className="text-sm leading-6 text-slate-300">
            Stops clubs that pretend to be Saker or official, or carry abuse. A reserved term is refused in club names; a blocked
            term in names and descriptions.
          </p>
          <ActionForm action={addClubTermAction} className="mt-4">
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
              <label className="sm:col-span-3">
                <span className="sr-only">Term</span>
                <input name="term" required maxLength={48} autoComplete="off" placeholder="e.g. official" className={inputClass} />
              </label>
              <label>
                <span className="sr-only">Matches</span>
                <select name="match" defaultValue="word" className={inputClass}>
                  {CLUB_MATCHES.map((match) => (
                    <option key={match} value={match}>
                      {MATCH_HELP[match][0].toUpperCase() + MATCH_HELP[match].slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="sr-only">Applies to</span>
                <select name="kind" defaultValue="reserved" className={inputClass}>
                  {CLUB_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      In {KIND_HELP[kind]}
                    </option>
                  ))}
                </select>
              </label>
              <ActionButton tone="primary" label="Add" pendingLabel="Adding…" />
            </div>
          </ActionForm>
          {lists.club === null ? (
            <p className="mt-4 text-sm text-red-300">The list could not be loaded. Reload to try again.</p>
          ) : (
            <ul className="mt-5 divide-y divide-border-dark">
              {lists.club.map((entry) => (
                <li key={entry.term} className="flex items-center gap-3 py-2">
                  <span className="font-mono text-sm text-white">{entry.term}</span>
                  <span className="text-xs text-slate-400">
                    {MATCH_HELP[entry.match] ?? entry.match} · {KIND_HELP[entry.kind] ?? entry.kind}
                  </span>
                  <ActionForm action={removeClubTermAction} hidden={{ term: entry.term }} className="ml-auto">
                    <button type="submit" className="text-xs font-semibold text-slate-500 transition-colors hover:text-red-300">
                      Remove
                    </button>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
