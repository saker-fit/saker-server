import "server-only";

import { getSessionUser } from "@/lib/auth/session";
import { getRuntime } from "@/lib/connect-ai/runtime";
import { revokeOwnerGrantFamilies } from "@/lib/connect-ai/oauth-server";
import { connectionIdsFromList, revokeAccountAiAccess, type AccountAiRevocationResult } from "@/lib/connect-ai/revoke-all";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { rpcByName, rpcNotInSnapshot } from "@/lib/supabase/typed";

/**
 * The signed-in person's own "sign out everywhere" step for Connect AI
 * (OPC-01): with their own session, list their connections, revoke them all
 * (`revoke_my_ai_connections`, SECURITY DEFINER, bound to auth.uid()), and drop
 * every saker.fit token family. Run it before the global sign-out, while the
 * session still works. Null when nobody is signed in.
 */
export async function revokeMyAiConnections(): Promise<AccountAiRevocationResult | null> {
  const user = await getSessionUser();
  if (!user) return null;
  const supabase = await createSupabaseServerClient();
  const runtime = getRuntime();
  return revokeAccountAiAccess({
    async listConnectionIds() {
      const { data, error } = await rpcByName(supabase, "saker_ai_connections", { p_action: "list", p_body: {} });
      if (error) throw error;
      return connectionIdsFromList(data);
    },
    async revokeInDatabase() {
      const { data, error } = await rpcNotInSnapshot(supabase, "revoke_my_ai_connections", {});
      if (error) throw error;
      if (typeof data !== "number") throw new Error("revoke_not_confirmed");
    },
    dropGrantFamilies: runtime ? (ids) => revokeOwnerGrantFamilies(runtime.store, user.id, ids) : null,
  });
}
