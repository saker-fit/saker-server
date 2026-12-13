/**
 * Ending an account's Connect AI access as part of "sign out everywhere"
 * (OPC-01). An assistant connection is not an Auth session: a global sign-out
 * or `admin_revoke_account_sessions` alone leaves it working. This revokes the
 * connections in the database and drops their saker.fit token families in the
 * connection store.
 *
 * Kept free of request and runtime imports so the order and the failure
 * handling can be tested directly; the callers supply the three operations.
 */
export interface AccountAiRevocation {
  /** The account's own connection ids, from the database (never a store scan). */
  listConnectionIds(): Promise<readonly string[]>;
  /** Sets revoked_at on every live connection of the account. */
  revokeInDatabase(): Promise<void>;
  /** Ends the token families of these connections; null when no store is configured. */
  dropGrantFamilies: ((ids: readonly string[]) => Promise<number>) | null;
}

export interface AccountAiRevocationResult {
  /** The database revocation was confirmed. */
  databaseRevoked: boolean;
  /** Token families ended; null when the store could not be reached or listed. */
  grantFamiliesEnded: number | null;
  /** Both steps confirmed (no store configured counts as nothing to end). */
  complete: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids from `{"items":[{"id": ...}, ...]}` (saker_ai_connections list or admin_account_ai_connections). */
export function connectionIdsFromList(data: unknown): string[] {
  const items = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) throw new Error("Unexpected AI connection list shape");
  const ids: string[] = [];
  for (const item of items) {
    const id = (item as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !UUID.test(id)) throw new Error("Unexpected AI connection list shape");
    ids.push(id.toLowerCase());
  }
  return ids;
}

/**
 * Lists first (the list needs nothing the revocation takes away), then revokes
 * in the database, then drops the token families. A failed step never stops
 * the next one: each ends access on its own, and the result says what was
 * confirmed so callers never claim more than happened.
 */
export async function revokeAccountAiAccess(ops: AccountAiRevocation): Promise<AccountAiRevocationResult> {
  let ids: readonly string[] | null = null;
  try {
    ids = await ops.listConnectionIds();
  } catch {
    ids = null;
  }
  let databaseRevoked = false;
  try {
    await ops.revokeInDatabase();
    databaseRevoked = true;
  } catch {
    databaseRevoked = false;
  }
  let grantFamiliesEnded: number | null = null;
  if (ops.dropGrantFamilies === null) {
    grantFamiliesEnded = 0;
  } else if (ids !== null) {
    try {
      grantFamiliesEnded = await ops.dropGrantFamilies(ids);
    } catch {
      grantFamiliesEnded = null;
    }
  }
  return { databaseRevoked, grantFamiliesEnded, complete: databaseRevoked && grantFamiliesEnded !== null };
}
