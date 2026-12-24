import Link from "next/link";
import { notFound } from "next/navigation";

import { Fact, Panel, StatusBadge, ago, formatUtc } from "@/app/ops/_components/status";
import SupportActionForm from "@/app/ops/accounts/[id]/support-action-form";
import { isAccountId } from "@/lib/admin/account-model";
import { loadAccount } from "@/lib/admin/accounts";
import { supportAvailability, type SupportAction } from "@/lib/admin/support-rules";
import { requireAdminPage } from "@/lib/auth/admin";

export const metadata = { title: "Account" };
export const dynamic = "force-dynamic";
// retry_deletion runs the whole account deletion inside this page's server action.
export const maxDuration = 300;

const UNAVAILABLE = <p className="text-sm text-builder-muted">This part could not be loaded just now.</p>;

const SUSPENSION_CATEGORIES = [
  { value: "spam", label: "Spam" },
  { value: "harassment", label: "Harassment" },
  { value: "impersonation", label: "Impersonation" },
  { value: "unsafe_content", label: "Unsafe content" },
  { value: "other", label: "Something else (say what in the reason)" },
];

const SUPPORT: Array<{ action: SupportAction; title: string; what: string; submit: string }> = [
  {
    action: "send_password_reset",
    title: "Send a password-reset email",
    what: "Sends the usual reset email to the address on the account. The person chooses their own new password; you never see it.",
    submit: "Send reset email",
  },
  {
    action: "resend_confirmation",
    title: "Resend the confirmation email",
    what: "Sends the sign-up confirmation again to the address on the account.",
    submit: "Resend confirmation",
  },
  {
    action: "revoke_sessions",
    title: "Sign out everywhere",
    what: "Ends every sign-in on every device at once, for example after a lost phone: the next request from any of them is refused and the person has to sign in again. The phone app keeps showing what it has already saved on the phone until then. Connected AI assistants are disconnected too; the person can connect them again after signing in. Their data and password do not change.",
    submit: "Sign out everywhere",
  },
  {
    action: "suspend_social",
    title: "Suspend social features",
    what: "Stops the account posting, commenting and following. Training, nutrition and everything private keep working. It can be restored.",
    submit: "Suspend social features",
  },
  {
    action: "restore_social",
    title: "Restore social features",
    what: "Ends a suspension so the account can post, comment and follow again.",
    submit: "Restore social features",
  },
  {
    action: "retry_deletion",
    title: "Finish a failed deletion",
    what: "Runs again a deletion the person asked for and that did not finish. It removes their data and their sign-in for good. It never starts a deletion nobody asked for.",
    submit: "Finish the deletion",
  },
];

export default async function AdminAccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await params;
  // Only a well-formed ID reaches the data layer or the audit log.
  if (!isAccountId(rawId)) notFound();
  const id = rawId.toLowerCase();
  const admin = await requireAdminPage(`/ops/accounts/${id}`);
  const account = await loadAccount(id);
  const { summary, deletion, moderation } = account;
  const failed = (part: (typeof account.unavailable)[number]) => account.unavailable.includes(part);

  // What can be done to this account in its current state. The server action checks again before acting.
  const available = supportAvailability({
    exists: account.exists,
    isSelf: admin.id === id,
    hasEmail: Boolean(summary?.email),
    emailConfirmed: summary?.emailConfirmed ?? false,
    deletion: failed("deletion") || !deletion
      ? undefined
      : deletion.requests[0]
        ? {
            status: deletion.requests[0].status,
            lastTouchedAt: deletion.requests[0].updatedAt,
            removalStarted: deletion.requests[0].removalStarted,
            failedStage: deletion.requests[0].failedStage,
          }
        : null,
    suspended: failed("moderation") ? undefined : moderation?.suspended === true,
  });

  // Nothing at all is known about this ID: it never existed. (If the deletion
  // requests could not be read, that is not known, so the page is shown.)
  if (!account.exists && !failed("deletion") && !deletion?.requests.length) notFound();

  return (
    <>
      <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8">
        <p className="text-sm">
          <Link href="/ops/accounts" prefetch={false} className="text-builder-muted underline-offset-4 hover:text-builder-text hover:underline">
            ← Accounts
          </Link>
        </p>
        <h1 className="mt-3 break-words font-headline text-3xl font-bold tracking-tight">{summary?.email ?? summary?.displayName ?? "Deleted account"}</h1>
        <p className="mt-2 break-all font-mono text-xs text-builder-muted">{id}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {!account.exists ? <StatusBadge tone="unknown">Account no longer exists</StatusBadge> : null}
          {summary && !summary.emailConfirmed ? <StatusBadge tone="warn">Email not confirmed</StatusBadge> : null}
          {account.banned ? <StatusBadge tone="problem">Sign-in blocked</StatusBadge> : null}
          {moderation?.suspended ? <StatusBadge tone="problem">Social features suspended</StatusBadge> : null}
          {deletion?.state === "in_progress" ? <StatusBadge tone="warn">Deletion in progress</StatusBadge> : null}
          {deletion?.state === "failed" ? <StatusBadge tone="problem">Deletion failed</StatusBadge> : null}
          {account.roles?.includes("admin") ? <StatusBadge tone="unknown">Admin</StatusBadge> : null}
          {failed("roles") ? <StatusBadge tone="unknown">Roles could not be checked</StatusBadge> : null}
        </div>
        <p className="mt-4 max-w-3xl text-sm leading-6 text-builder-muted">
          This page shows the state of the account and how much has been logged, not what was logged. Opening it was recorded in the audit log, and so is every action taken below.
        </p>
      </section>

      {summary ? (
        <Panel title="Sign-in">
          <dl className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            <Fact label="Email">{summary.email ?? "None"}</Fact>
            <Fact label="Email confirmed">{summary.emailConfirmed ? "Yes" : "No"}</Fact>
            <Fact label="Email ownership proven">
              {failed("emailProof") || account.emailProven === null ? "Could not be checked" : account.emailProven ? "Yes" : "No"}
            </Fact>
            <Fact label="Sign-in methods">{account.signInMethods.length ? account.signInMethods.join(", ") : "–"}</Fact>
            <Fact label="Created">{formatUtc(summary.createdAt)}</Fact>
            <Fact label="Last sign-in">
              {summary.lastSignInAt ? `${formatUtc(summary.lastSignInAt)} (${ago(summary.lastSignInAt)})` : "Never"}
            </Fact>
          </dl>
        </Panel>
      ) : null}

      {account.exists ? (
        <Panel title="Profile and modules">
          {account.profile ? (
            <dl className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
              <Fact label="Display name">{summary?.displayName ?? "Not set"}</Fact>
              <Fact label="Username">{summary?.username ? `@${summary.username}` : "Not set"}</Fact>
              <Fact label="Profile visibility">{account.profile.isPublic === null ? "–" : account.profile.isPublic ? "Public" : "Private"}</Fact>
              <Fact label="Setup finished">{account.profile.onboardingCompletedAt ? formatUtc(account.profile.onboardingCompletedAt) : "Not yet"}</Fact>
              <Fact label="Time zone">{account.profile.timezone ?? "–"}</Fact>
              <Fact label="Language">{account.profile.language ?? "–"}</Fact>
              <Fact label="Units">{account.profile.unitSystem ?? "–"}</Fact>
            </dl>
          ) : failed("profile") ? (
            UNAVAILABLE
          ) : (
            <p className="text-sm text-builder-muted">This account has no profile yet: setup was never started.</p>
          )}
          <h3 className="mt-6 text-sm font-semibold">Modules</h3>
          {account.modules ? (
            <ul className="mt-2 flex flex-wrap gap-2">
              {account.modules.map((module) => (
                <li key={module.label}>
                  <StatusBadge tone={module.enabled ? "ok" : "unknown"}>
                    {module.label}: {module.enabled ? "on" : "off"}
                  </StatusBadge>
                </li>
              ))}
            </ul>
          ) : failed("modules") ? (
            <div className="mt-2">{UNAVAILABLE}</div>
          ) : (
            <p className="mt-2 text-sm text-builder-muted">No settings have been saved, so the app's defaults apply.</p>
          )}
        </Panel>
      ) : null}

      {account.exists ? (
        <Panel
          title="What has been logged"
          aside={account.lastActivityAt ? `Most recent: ${formatUtc(account.lastActivityAt)} (${ago(account.lastActivityAt)})` : "Nothing logged yet"}
        >
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">Counts and most recent entry for each kind of data</caption>
            <thead className="text-xs uppercase tracking-[0.2em] text-builder-muted">
              <tr>
                <th scope="col" className="py-2 pr-4 font-medium">Kind</th>
                <th scope="col" className="px-4 py-2 text-right font-medium">Count</th>
                <th scope="col" className="py-2 pl-4 font-medium">Most recent</th>
              </tr>
            </thead>
            <tbody>
              {account.activity.map((line) => (
                <tr key={line.label} className="border-t border-builder-border">
                  <th scope="row" className="py-2.5 pr-4 font-normal">{line.label}</th>
                  <td className="px-4 py-2.5 text-right tabular-nums">{line.count === null ? "Could not be counted" : line.count.toLocaleString("en-US")}</td>
                  <td className="py-2.5 pl-4 text-builder-muted">{line.latest ? formatUtc(line.latest) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      ) : null}

      {account.exists ? (
        <Panel title="AI assistant connections" aside="Names and dates only">
          {account.aiConnections.state === "missing" ? (
            <p className="text-sm text-builder-muted">Not available yet: the database does not have the read this needs.</p>
          ) : account.aiConnections.state === "unavailable" ? (
            UNAVAILABLE
          ) : account.aiConnections.items.length === 0 ? (
            <p className="text-sm text-builder-muted">No AI assistant has ever been connected to this account.</p>
          ) : (
            <>
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">AI assistant connections for this account</caption>
                <thead className="text-xs uppercase tracking-[0.2em] text-builder-muted">
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">Assistant</th>
                    <th scope="col" className="px-4 py-2 font-medium">State</th>
                    <th scope="col" className="px-4 py-2 font-medium">Connected</th>
                    <th scope="col" className="py-2 pl-4 font-medium">Used in the last hour</th>
                  </tr>
                </thead>
                <tbody>
                  {account.aiConnections.items.map((connection) => (
                    <tr key={connection.id} className="border-t border-builder-border align-top">
                      <th scope="row" className="py-2.5 pr-4 font-normal">
                        {connection.clientName ?? "Name not recorded"}
                        {connection.clientHost ? <span className="block text-xs text-builder-muted">{connection.clientHost}</span> : null}
                        <span className="block text-xs text-builder-muted">{connection.permissions.length} permissions</span>
                      </th>
                      <td className="px-4 py-2.5">
                        {connection.status === "revoked"
                          ? `Disconnected ${connection.revokedAt ? formatUtc(connection.revokedAt) : ""}`
                          : connection.status === "waiting"
                            ? "Waiting for the assistant to finish connecting"
                            : "Connected"}
                      </td>
                      <td className="px-4 py-2.5 text-builder-muted">{formatUtc(connection.createdAt)}</td>
                      <td className="py-2.5 pl-4 text-builder-muted">
                        {connection.status === "revoked" ? "–" : connection.usedInLastHour === null ? "Could not be checked" : connection.usedInLastHour ? "Yes" : "No"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-4 text-sm text-builder-muted">
                Only use within the last hour is recorded, so "No" does not mean it was never used.
                {account.aiConnections.storeReadable ? "" : " The connection store could not be read, so names and recent use are missing."}
              </p>
            </>
          )}
        </Panel>
      ) : null}

      <Panel title="Social moderation">
        {failed("moderation") ? (
          UNAVAILABLE
        ) : moderation === null && account.exists ? (
          <p className="text-sm text-builder-muted">No moderation record: social features have never been suspended for this account.</p>
        ) : moderation ? (
          <dl className="grid gap-5 sm:grid-cols-3">
            <Fact label="Suspended">{moderation.suspended ? "Yes" : "No"}</Fact>
            <Fact label="Since">{moderation.since ? formatUtc(moderation.since) : "–"}</Fact>
            <Fact label="Reason">{moderation.reason ?? "–"}</Fact>
          </dl>
        ) : (
          <p className="text-sm text-builder-muted">Not applicable: the account no longer exists.</p>
        )}
      </Panel>

      <Panel title="Deletion requests">
        {failed("deletion") || deletion === null ? (
          UNAVAILABLE
        ) : deletion.requests.length ? (
          <ul className="space-y-3">
            {deletion.requests.map((request) => (
              <li key={request.id} className="rounded-2xl border border-builder-border p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <StatusBadge tone={request.status === "completed" ? "ok" : request.status === "failed" ? "problem" : "warn"}>
                    {request.status === "in_progress" ? "In progress" : request.status === "failed" ? "Failed" : "Completed"}
                  </StatusBadge>
                  <span className="text-sm text-builder-muted">
                    Asked {formatUtc(request.createdAt)} through {request.requestedVia || "an unknown route"}
                    {request.completedAt ? `, finished ${formatUtc(request.completedAt)}` : ""}
                    {request.attempts > 1 ? `, ${request.attempts} attempts` : ""}
                  </span>
                </div>
                {request.failureReason ? <p className="mt-2 text-sm text-red-200">Reason recorded: {request.failureReason}</p> : null}
                {request.status === "failed" ? (
                  <p className="mt-2 text-sm text-builder-muted">
                    {request.failedStage ? `Stopped at: ${request.failedStage}. ` : ""}
                    {request.removalStarted ? "Data removal had started, so the account is locked until the deletion is finished." : "No data had been removed; the account still works."}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-builder-muted">This person has not asked for their account to be deleted.</p>
        )}
      </Panel>

      <Panel title="Support actions" aside="Each needs a reason and is recorded">
        <ul className="grid gap-4 lg:grid-cols-2">
          {SUPPORT.map((item) => {
            const state = available[item.action];
            return (
              <li key={item.action} className="rounded-2xl border border-builder-border p-4">
                <h3 className="text-sm font-semibold">{item.title}</h3>
                <p className="mt-1 text-sm leading-6 text-builder-muted">{item.what}</p>
                {state.allowed ? (
                  <SupportActionForm
                    accountId={id}
                    action={item.action}
                    submitLabel={item.submit}
                    categories={item.action === "suspend_social" ? SUSPENSION_CATEGORIES : undefined}
                  />
                ) : (
                  <p className="mt-3 text-sm text-builder-muted">Not available: {state.why}</p>
                )}
              </li>
            );
          })}
        </ul>
        <p className="mt-4 max-w-3xl text-sm leading-6 text-builder-muted">
          There is no way here to change an email address, set a password, sign in as the person, or start a deletion. Those stay with the person.
        </p>
      </Panel>

      <Panel title="Admin activity on this account" aside={<Link href="/ops/audit" prefetch={false} className="underline-offset-4 hover:underline">Full audit log</Link>}>
        {failed("audit") || account.audit === null ? (
          UNAVAILABLE
        ) : account.audit.length ? (
          <ul className="divide-y divide-builder-border text-sm">
            {account.audit.map((entry) => (
              <li key={entry.id} className="flex flex-wrap justify-between gap-3 py-2">
                <span>{entry.action}</span>
                <span className="text-builder-muted">
                  {formatUtc(entry.createdAt)} · admin <span className="font-mono text-xs">{entry.adminUserId.slice(0, 8)}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-builder-muted">No admin has opened or changed this account before.</p>
        )}
      </Panel>
    </>
  );
}
