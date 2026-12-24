/**
 * Retires an account's Connect AI (MCP) connections during account deletion.
 *
 * The website's deletion path (saker_website lib/account-deletion/cleanup-ai.ts
 * and lib/connect-ai/store.ts `retireForDeletedAccount`) does the same thing.
 * Both paths read the same service-only manifest RPC,
 * `public.account_deletion_ai_manifest`, so the database decides which
 * connections belong to the account. The connection store itself is an
 * Upstash Redis REST database; the Lua script, key names and tombstone shape
 * below must stay byte-for-byte equal to the website's, so a connection
 * retired by either path looks the same.
 */

import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2.120.0';
import type { FetchLike } from './revenuecat.ts';

export interface AiConnectionRetirer {
  /** Retires one connection and removes its previews, approvals and grant. */
  retire(
    owner: string,
    deletionRequestId: string,
    connectionId: string,
    previewIds: string[],
  ): Promise<void>;
}

export type AiManifest = Map<string, Set<string>>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[a-f0-9]{64}$/;
const MANIFEST_PAGE_LIMIT = 500;
const MANIFEST_MAX_PAGES = 1000;
const PREVIEW_BATCH = 1000;
const STORE_TIMEOUT_MS = 5000;
const STORE_MAX_RESPONSE_BYTES = 800_000;

/** Error text is a code only: never the token, the URL or stored values. */
export class AiCleanupError extends Error {
  constructor(code: string) {
    super(`ai_cleanup_failed:${code}`);
    this.name = 'AiCleanupError';
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/**
 * Reads every page of the manifest. Requires an `in_progress` deletion
 * request with this exact id and owner (the RPC refuses otherwise).
 */
export async function readAiManifest(
  client: SupabaseClient,
  owner: string,
  requestId: string,
): Promise<AiManifest> {
  const connections: AiManifest = new Map();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < MANIFEST_MAX_PAGES; page++) {
    const { data, error } = await client.rpc('account_deletion_ai_manifest', {
      p_user_id: owner,
      p_request_id: requestId,
      p_after: cursor,
      p_limit: MANIFEST_PAGE_LIMIT,
    });
    if (
      error || !data || data.user_id !== owner ||
      data.request_id !== requestId ||
      !Array.isArray(data.connection_ids) ||
      !Array.isArray(data.preview_connections)
    ) {
      throw new AiCleanupError('manifest_unavailable');
    }
    for (const id of data.connection_ids) {
      if (!isUuid(id)) throw new AiCleanupError('manifest_invalid');
      if (!connections.has(id)) connections.set(id, new Set());
    }
    for (const preview of data.preview_connections) {
      if (!isUuid(preview?.connection_id) || !isUuid(preview?.preview_id)) {
        throw new AiCleanupError('manifest_invalid');
      }
      const ids = connections.get(preview.connection_id) ?? new Set<string>();
      ids.add(preview.preview_id);
      connections.set(preview.connection_id, ids);
    }
    if (data.next_cursor == null) return connections;
    if (
      typeof data.next_cursor !== 'string' || seen.has(data.next_cursor)
    ) {
      throw new AiCleanupError('manifest_incomplete');
    }
    seen.add(data.next_cursor);
    cursor = data.next_cursor;
  }
  throw new AiCleanupError('manifest_incomplete');
}

/** Retires every connection in the manifest. Safe to repeat after a partial failure. */
export async function retireAiManifest(
  retirer: AiConnectionRetirer,
  owner: string,
  requestId: string,
  manifest: AiManifest,
): Promise<void> {
  for (const [id, previewSet] of manifest) {
    const ids = [...previewSet];
    for (
      let offset = 0;
      offset < Math.max(1, ids.length);
      offset += PREVIEW_BATCH
    ) {
      await retirer.retire(
        owner,
        requestId,
        id,
        ids.slice(offset, offset + PREVIEW_BATCH),
      );
    }
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

// Identical to the website's retireForDeletedAccount script.
const RETIRE_LUA =
  "local raw=redis.call('GET',KEYS[1])\nif not raw then return 1 end\nlocal c=cjson.decode(raw)\nif c.owner~=ARGV[1] and not(c.revoked and c.ownerHash==ARGV[3]) then return 0 end\nlocal identity=redis.call('GET',KEYS[2])\nif identity and identity~=ARGV[1] and identity~='retired' then return 0 end\nredis.call('SET',KEYS[2],'retired')\nredis.call('SET',KEYS[1],cjson.encode({revoked=true,identity=c.identity,deletion=ARGV[2],ownerHash=ARGV[3]}))\nfor i=4,#KEYS do redis.call('DEL',KEYS[i]) end\nfor i=5,#KEYS do redis.call('SREM',KEYS[3],KEYS[i]) end\nif redis.call('SCARD',KEYS[3])==0 then redis.call('DEL',KEYS[3]) end\nreturn 1";

const key = (kind: string, id: string) => 'saker-ai:v1:' + kind + ':' + id;

/**
 * The Connect AI store over the Upstash REST API: the same URL and read/write
 * token the website uses (`CONNECT_AI_KV_REST_API_URL` / `_TOKEN`).
 */
export function createRedisAiConnectionRetirer(
  restUrl: string,
  restToken: string,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): AiConnectionRetirer {
  let url: URL;
  try {
    url = new URL(restUrl.trim());
  } catch (_) {
    throw new AiCleanupError('bad_store_url');
  }
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password) {
    throw new AiCleanupError('bad_store_url');
  }
  const token = restToken.trim();
  if (!token) throw new AiCleanupError('bad_store_token');

  async function command(args: (string | number)[]): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
        redirect: 'error',
        signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
      });
    } catch (_) {
      throw new AiCleanupError('store_unreachable');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new AiCleanupError(`store_http_${response.status}`);
    }
    const text = await response.text();
    if (text.length > STORE_MAX_RESPONSE_BYTES) {
      throw new AiCleanupError('store_response_too_large');
    }
    let data: { result?: unknown; error?: unknown };
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new AiCleanupError('store_response_invalid');
    }
    if (data?.error || !Object.hasOwn(data ?? {}, 'result')) {
      throw new AiCleanupError('store_unavailable');
    }
    return data.result;
  }

  return {
    async retire(owner, deletionRequestId, id, previewIds) {
      if (!isUuid(owner) || !isUuid(deletionRequestId) || !isUuid(id)) {
        throw new AiCleanupError('invalid_manifest');
      }
      if (previewIds.length > PREVIEW_BATCH || !previewIds.every(isUuid)) {
        throw new AiCleanupError('invalid_manifest');
      }
      const raw = await command(['GET', key('connection', id)]);
      if (raw === null) return;
      if (typeof raw !== 'string') throw new AiCleanupError('invalid_record');
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(raw);
      } catch (_) {
        throw new AiCleanupError('invalid_record');
      }
      const deletion = await sha256Hex(JSON.stringify([owner, deletionRequestId]));
      const ownerHash = await sha256Hex(owner);
      if (
        record.owner !== owner &&
        !(record.revoked === true && record.ownerHash === ownerHash)
      ) {
        throw new AiCleanupError('owner_mismatch');
      }
      const identity = record.identity;
      if (typeof identity !== 'string' || !HEX64.test(identity)) {
        throw new AiCleanupError('invalid_record');
      }
      const previewPrefix = key('preview', id + ':');
      const approvalPrefix = key('approval', id + ':');
      const grantKey = key('oauth-grant', id);
      const validContentKey = (k: string) =>
        k === grantKey ||
        (k.startsWith(previewPrefix) && isUuid(k.slice(previewPrefix.length))) ||
        (k.startsWith(approvalPrefix) && isUuid(k.slice(approvalPrefix.length)));

      const removeBatch = async (content: string[]) => {
        if (content.some((k) => !validContentKey(k))) {
          throw new AiCleanupError('invalid_manifest');
        }
        const result = await command([
          'EVAL',
          RETIRE_LUA,
          4 + content.length,
          key('connection', id),
          key('identity', identity),
          key('content', id),
          key('verified', id),
          ...content,
          owner,
          deletion,
          ownerHash,
        ]);
        if (result !== 1) throw new AiCleanupError('owner_mismatch');
      };

      await removeBatch([
        ...new Set(
          previewIds.flatMap((p) => [previewPrefix + p, approvalPrefix + p]),
        ),
      ]);
      // Walk only this connection's own content index, never the namespace.
      let cursor = '0';
      for (let pass = 0; pass < 1000; pass++) {
        const reply = await command([
          'SSCAN',
          key('content', id),
          cursor,
          'COUNT',
          100,
        ]);
        if (
          !Array.isArray(reply) || reply.length !== 2 ||
          typeof reply[0] !== 'string' || !/^\d{1,20}$/.test(reply[0]) ||
          !Array.isArray(reply[1]) || reply[1].length > 1000 ||
          !reply[1].every((k: unknown) => typeof k === 'string')
        ) {
          throw new AiCleanupError('store_response_invalid');
        }
        const [next, content] = reply as [string, string[]];
        if (content.length) {
          await removeBatch(content);
          cursor = '0';
        } else if (next === '0') {
          return;
        } else {
          cursor = next;
        }
      }
      throw new AiCleanupError('batch_incomplete');
    },
  };
}
