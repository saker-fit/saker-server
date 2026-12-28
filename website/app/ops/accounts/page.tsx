import Link from "next/link";

import PageHeader, { buttonPrimary, inputClass } from "@/app/ops/_components/page-header";
import { Panel, StatusBadge, ago, formatUtc } from "@/app/ops/_components/status";
import { parseAccountQuery } from "@/lib/admin/account-model";
import { searchAccounts } from "@/lib/admin/accounts";
import { requireAdminPage } from "@/lib/auth/admin";

export const metadata = { title: "Accounts" };
export const dynamic = "force-dynamic";

const HEADINGS = {
  latest: "Newest accounts",
  id: "Account with this ID",
  email: "Accounts with a matching email",
  name: "Accounts with a matching name or username",
  too_short: "Type at least 2 characters",
} as const;

export default async function AdminAccountsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage("/ops/accounts");
  const params = await searchParams;
  const typed = typeof params.q === "string" ? params.q.trim().slice(0, 120) : "";
  const result = await searchAccounts(parseAccountQuery(params.q));
  const { counts } = result;

  return (
    <>
      <PageHeader
        eyebrow="Community"
        title="Accounts"
        description="Find someone who wrote in for help and see the state of their account: sign-in, email, suspension, deletion and how much they have logged. Never what they logged. Support actions are on each account's page."
      />
      <Panel title="Find an account" aside="Every search and every account you open is recorded in the audit log.">
        <form className="flex flex-wrap items-end gap-3" role="search">
          <label className="block min-w-[260px] flex-1">
            <span className="mb-1 block text-xs uppercase tracking-[0.3em] text-builder-muted">Email, name, username or account ID</span>
            <input
              type="search"
              name="q"
              defaultValue={typed}
              maxLength={120}
              autoComplete="off"
              className={inputClass}
            />
          </label>
          <button type="submit" className={buttonPrimary}>
            Search
          </button>
        </form>
        <p className="mt-3 text-sm text-builder-muted">
          Text with an “@” searches email addresses. Other text searches display names and usernames. A full account ID opens that account.
        </p>
      </Panel>

      {counts ? (
        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Account numbers">
          {[
            { label: counts.complete ? "Accounts" : "Accounts (newest 200)", value: counts.total, detail: `${counts.emailUnconfirmed} without a confirmed email` },
            { label: "New in 7 days", value: counts.newLast7Days, detail: `${counts.newLast30Days} in 30 days` },
            { label: "Signed in, 7 days", value: counts.signedInLast7Days, detail: "Last sign-in, not last use" },
            { label: "Signed in, 30 days", value: counts.signedInLast30Days, detail: null },
          ].map((tile) => (
            <div key={tile.label} className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
              <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">{tile.label}</p>
              <p className="mt-4 text-4xl font-semibold text-builder-text">{tile.value}</p>
              {tile.detail ? <p className="mt-2 text-sm text-builder-muted">{tile.detail}</p> : null}
            </div>
          ))}
        </section>
      ) : null}

      <Panel
        title={HEADINGS[result.query.kind]}
        aside={result.query.kind === "too_short" ? null : `${result.accounts.length} shown${result.partial ? ", more may match" : ""}`}
      >
        {result.accounts.length ? (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="text-xs uppercase tracking-[0.2em] text-builder-muted">
                <tr>
                  <th scope="col" className="py-2 pr-4 font-medium">Email</th>
                  <th scope="col" className="px-4 py-2 font-medium">Name</th>
                  <th scope="col" className="px-4 py-2 font-medium">Created</th>
                  <th scope="col" className="px-4 py-2 font-medium">Last sign-in</th>
                  <th scope="col" className="py-2 pl-4 font-medium"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody>
                {result.accounts.map((account) => (
                  <tr key={account.id} className="border-t border-builder-border align-top">
                    <th scope="row" className="max-w-[20rem] break-words py-3 pr-4 font-normal">
                      {account.email ?? "No email"}
                      {account.emailConfirmed ? null : (
                        <span className="ml-2"><StatusBadge tone="warn">Not confirmed</StatusBadge></span>
                      )}
                    </th>
                    <td className="px-4 py-3">
                      {account.displayName ?? "–"}
                      {account.username ? <span className="block text-builder-muted">@{account.username}</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-builder-muted">{formatUtc(account.createdAt)}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-builder-muted">
                      {account.lastSignInAt ? (
                        <>
                          {formatUtc(account.lastSignInAt)}
                          <span className="block">{ago(account.lastSignInAt)}</span>
                        </>
                      ) : (
                        "Never"
                      )}
                    </td>
                    <td className="py-3 pl-4 text-right">
                      <Link
                        href={`/ops/accounts/${account.id}`}
                        prefetch={false}
                        aria-label={`Open ${account.email ?? account.displayName ?? "account"}`}
                        className="rounded-xl border border-builder-border px-3 py-1.5 text-sm text-builder-text hover:bg-builder-surface-hover"
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-builder-muted">
            {result.query.kind === "too_short"
              ? "One character matches too much to be useful."
              : result.query.kind === "latest"
                ? "There are no accounts yet."
                : "No account matches. Check the spelling, or search by a different detail."}
          </p>
        )}
        {result.partial ? (
          <p className="mt-4 text-sm text-builder-muted">
            {result.query.kind === "email" && result.emailScope === "all"
              ? "Only the first 20 matches are shown. Narrow the search, or use the account ID."
              : result.query.kind === "email"
                ? "Email search read the newest 1,000 accounts and shows the first 25 matches. Narrow the search, or use the account ID."
                : "Only the first 25 are shown. Narrow the search to see others."}
          </p>
        ) : null}
      </Panel>
    </>
  );
}
