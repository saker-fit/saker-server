import FilterBar from "@/app/ops/_components/filter-bar";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, OPS_PAGE_SIZE } from "@/lib/admin/pagination";
import FormField from "@/app/ops/_components/form-field";
import SubmitButton from "@/app/ops/_components/form-state";
import { createShareTokenAction, revokeShareTokenAction } from "@/app/ops/share-tokens/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { getEventInstances, getShareTokens } from "@/lib/admin/queries";

function getTokenStatus(token: {
  expires_at: string | null;
  revoked_at: string | null;
}) {
  if (token.revoked_at) return "revoked";
  if (token.expires_at && new Date(token.expires_at).getTime() <= Date.now()) return "expired";
  return "active";
}

export default async function AdminShareTokensPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage("/ops/share-tokens");
  const resolvedSearchParams = await searchParams;
  const page = opsPage(resolvedSearchParams.page);
  const tokenSearch =
    typeof resolvedSearchParams.token === "string" ? resolvedSearchParams.token : "";
  const [rows, eventInstances] = await Promise.all([
    getShareTokens({ token: tokenSearch, page }),
    getEventInstances({ status: "", search: "", visibility: "" }),
  ]);
  const tokens = rows.slice(0, OPS_PAGE_SIZE);

  return (
    <>
      <OpsPagination path="/ops/share-tokens" params={resolvedSearchParams} page={page} hasMore={rows.length > OPS_PAGE_SIZE} />
      <FilterBar
        title="Share tokens"
        description="Lookup opaque event share tokens, revoke them, or create new ones."
      >
        <form className="flex flex-wrap items-end gap-3">
          <FormField label="Token Lookup">
            <input
              type="text"
              name="token"
              defaultValue={tokenSearch}
              placeholder="Paste token to look up"
              className="min-w-[320px] rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <button
            type="submit"
            className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
          >
            Lookup
          </button>
        </form>
      </FilterBar>

      <FilterBar
        title="Create share token"
        description="Tokens are generated server-side with cryptographically secure randomness."
      >
        <form action={createShareTokenAction} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <FormField label="Event Instance">
            <select
              name="event_instance_id"
              required
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">Select event instance</option>
              {eventInstances.map((instance) => (
                <option key={instance.id} value={instance.id}>
                  {instance.name} ({instance.date})
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Expires At">
            <input
              type="datetime-local"
              name="expires_at"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <div className="flex items-end">
            <SubmitButton idleLabel="Create token" pendingLabel="Creating..." />
          </div>
        </form>
      </FilterBar>

      <section className="space-y-4">
        {tokens.map((token) => {
          const status = getTokenStatus(token);
          return (
            <article
              key={token.token}
              className="rounded-3xl border border-builder-border bg-builder-surface/70 p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="break-all font-mono text-sm text-builder-text">{token.token}</h2>
                  <p className="mt-2 text-xs uppercase tracking-[0.3em] text-builder-muted">
                    {status} · instance {token.event_instance_id}
                  </p>
                  <p className="mt-2 text-sm text-builder-muted">
                    Created {new Date(token.created_at).toLocaleString()}
                    {token.expires_at ? ` · Expires ${new Date(token.expires_at).toLocaleString()}` : ""}
                  </p>
                </div>

                {status === "active" ? (
                  <form action={revokeShareTokenAction}>
                    <input type="hidden" name="token" value={token.token} />
                    <SubmitButton
                      idleLabel="Revoke token"
                      pendingLabel="Revoking..."
                      className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </form>
                ) : null}
              </div>
            </article>
          );
        })}
      </section>
    </>
  );
}
