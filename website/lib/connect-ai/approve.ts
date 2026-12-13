import "server-only";
import { SakerApiError, SakerClient } from "@saker/api-client";
import { apiOptions, type getRuntime } from "@/lib/connect-ai/runtime";
import { signDelegation } from "@/lib/connect-ai/identity";
import { AccessDenied } from "@/lib/mcp/access";
import type { ConnectConfig } from "@/lib/connect-ai/config";
import { isChangesetPreview, type Connection, type StoredPreview } from "@/lib/connect-ai/store";
import { changesetAppliedDecoder, changesetScopes, contractRequest } from "@/lib/mcp/contract-api";

type Runtime = NonNullable<ReturnType<typeof getRuntime>>;

/** The assistant name shown to the athlete for this connection. */
export function assistantName(c: ConnectConfig, connection: Connection) {
  return (
    c.clients.find((x) => x.id === connection.clientId)?.name ??
    (connection.clientName && connection.clientHost
      ? connection.clientName + " (" + connection.clientHost + ")"
      : "AI assistant")
  );
}

/**
 * The owner's live preview, or `preview: null` when it is missing or expired.
 * Only someone whose saved consent and live grant both cover every scope the
 * preview writes may see or approve it. Shared by the website's Approve and the
 * Saker app's approve so both paths enforce the same checks.
 */
export async function ownedPreview(r: Runtime, owner: string, connectionId: string, previewId: string) {
  const connection = await r.store.connection(connectionId);
  if (!connection || connection.revoked || connection.owner !== owner) throw new AccessDenied(403);
  const preview = await r.store.preview(connection.id, previewId);
  if (!preview || preview.preview_id !== previewId || Date.parse(preview.expires_at) <= Date.now())
    return { connection, preview: null };
  const needed = isChangesetPreview(preview) ? changesetScopes(preview.changes) : ["planner:write"];
  const me = await new SakerClient({
    ...apiOptions(r.config),
    accessToken: () => signDelegation(r.config, connection.id),
  }).me();
  if (
    me.id !== owner ||
    needed.some((scope) => !(connection.permissions as string[]).includes(scope) || !(me.permissions as string[]).includes(scope))
  )
    throw new AccessDenied(403);
  return { connection, preview };
}

/**
 * Approving applies at once with the same approval-bound delegation the
 * assistant's apply call would use, so the athlete's one tap saves the change.
 * A later apply from the assistant returns the same receipt (duplicate).
 */
async function applyApproved(c: ConnectConfig, connection: Connection, preview: StoredPreview, signal: AbortSignal) {
  const token = () => signDelegation(c, connection.id, preview.preview_id);
  if (isChangesetPreview(preview)) {
    const result = changesetAppliedDecoder.parse(
      await contractRequest({ base: c.apiBase, path: "changes/apply", token: await token(), body: { preview_id: preview.preview_id }, signal }),
    );
    return { duplicate: result.duplicate };
  }
  await new SakerClient({ ...apiOptions(c), accessToken: token }).applyPlanChanges({ preview_id: preview.preview_id }, { signal });
  return { duplicate: false };
}

export type ApproveOutcome =
  | { kind: "applied"; duplicate: boolean; domains: string[] }
  | { kind: "expired" }
  | { kind: "conflict" };

/** Records the owner's approval, then applies the reviewed preview. */
export async function approveAndApply(
  r: Runtime,
  owner: string,
  connectionId: string,
  previewId: string,
  signal: AbortSignal,
): Promise<ApproveOutcome> {
  const { connection, preview } = await ownedPreview(r, owner, connectionId, previewId);
  if (!preview) return { kind: "expired" };
  if (!(await r.store.approve(connection, preview))) throw new AccessDenied(403);
  try {
    const applied = await applyApproved(r.config, connection, preview, signal);
    return { kind: "applied", duplicate: applied.duplicate, domains: previewDomains(preview) };
  } catch (error) {
    // The approval stays recorded: retrying Approve, or the assistant's own
    // apply, finishes the same reviewed change.
    if (error instanceof SakerApiError && error.status === 409) return { kind: "conflict" };
    if (error instanceof SakerApiError && error.status === 410) return { kind: "expired" };
    throw error;
  }
}

/** Domains a preview writes, so a client can refresh the affected screens. */
export function previewDomains(preview: StoredPreview): string[] {
  if (!isChangesetPreview(preview)) return ["planner"];
  return [...new Set(preview.changes.map((change) => change.domain))].sort();
}
