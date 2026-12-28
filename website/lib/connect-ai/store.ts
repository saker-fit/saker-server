import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import type { PlanPreview } from "@saker/api-client";
import type { ChangesetPreview } from "../mcp/contract-api.ts";
import type { ConnectConfig } from "./config.ts";
import { PERMISSIONS } from "./config.ts";
import { boundedJson, timeout } from "./http.ts";
const connectionSchema = z
  .object({
    id: z.uuid(),
    owner: z.uuid(),
    identity: z.string().regex(/^[a-f0-9]{64}$/),
    clientId: z.string().min(1),
    permissions: z.array(z.enum(PERMISSIONS)),
    createdAt: z.number().int(),
    revoked: z.boolean(),
    /** Unclaimed family link (clientId "pending:<family>") expires at this second. */
    pendingUntil: z.number().int().optional(),
    /** Registered display name and redirect host of a claimed dynamic client. */
    clientName: z.string().max(80).optional(),
    clientHost: z.string().max(253).optional(),
    /** "saker": saker.fit issued this client's tokens after a Saker sign-in; absent means Auth0. */
    authority: z.literal("saker").optional(),
  })
  .strict();

/** An approval never outlives its preview, and never lasts longer than this. */
export const APPROVAL_MAX_SECONDS = 900;
/** Requests one Saker account may make to /mcp in 24 hours. */
export const ACCOUNT_DAILY_REQUEST_LIMIT = 5_000;

export type Connection = z.infer<typeof connectionSchema>;
/** Plan previews predate the kind marker; changesets are always marked. */
export type StoredPreview = PlanPreview | (ChangesetPreview & { kind: "changeset" });
export const isChangesetPreview = (p: StoredPreview): p is ChangesetPreview & { kind: "changeset" } =>
  "kind" in p && p.kind === "changeset";
export const identityKey = (issuer: string, subject: string) =>
  createHash("sha256")
    .update(JSON.stringify([issuer, subject]))
    .digest("hex");
export class ConnectionStore {
  constructor(
    private readonly config: Pick<
      ConnectConfig,
      "redisUrl" | "redisToken" | "encryptionKey"
    >,
  ) {}
  async command(
    args: (string | number)[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await fetch(this.config.redisUrl, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + this.config.redisToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
      redirect: "error",
      signal: timeout(signal),
    });
    const data = (await boundedJson(response, 800000)) as {
      result?: unknown;
      error?: unknown;
    };
    if (data.error || !Object.hasOwn(data, "result"))
      throw new Error("Connection store unavailable");
    return data.result;
  }
  key(kind: string, id: string) {
    return "saker-ai:v1:" + kind + ":" + id;
  }
  async get<T>(key: string, signal?: AbortSignal): Promise<T | null> {
    const value = await this.command(["GET", key], signal);
    if (value === null) return null;
    if (typeof value !== "string") throw new Error("Invalid stored record");
    return JSON.parse(value) as T;
  }
  async connection(
    id: string,
    signal?: AbortSignal,
  ): Promise<Connection | null> {
    if (!z.uuid().safeParse(id).success) return null;
    const value = await this.get(this.key("connection", id), signal);
    if (value === null || retiredSchema.safeParse(value).success) return null;
    const connection = connectionSchema.parse(value);
    if (connection.id !== id) throw new Error("Invalid stored connection identity");
    return connection;
  }
  async resolve(identity: string, clientId: string, signal?: AbortSignal) {
    const id = await this.command(
      ["GET", this.key("binding", identityKey(identity, clientId))],
      signal,
    );
    return typeof id === "string" ? this.connection(id, signal) : null;
  }
  async bind(connection: Connection): Promise<boolean> {
    const c = connectionSchema.parse(connection);
    // Permanent identity ownership; retired subjects remain tombstones. No email matching.
    const lua =
      "local owner = redis.call('GET', KEYS[1])\nif owner and owner ~= ARGV[1] then return 0 end\nlocal old = redis.call('GET', KEYS[2])\nif old then\n local raw = redis.call('GET', ARGV[4] .. old)\n if not raw or not cjson.decode(raw).revoked then return 0 end\nend\nif redis.call('EXISTS', KEYS[3]) == 1 then return 0 end\nredis.call('SET', KEYS[1], ARGV[1])\nredis.call('SET', KEYS[2], ARGV[2])\nredis.call('SET', KEYS[3], ARGV[3])\nreturn 1";
    const result = await this.command([
      "EVAL",
      lua,
      3,
      this.key("identity", c.identity),
      this.key("binding", identityKey(c.identity, c.clientId)),
      this.key("connection", c.id),
      c.owner,
      c.id,
      JSON.stringify(c),
      this.key("connection", ""),
    ]);
    return result === 1;
  }
  /**
   * The first verified token from a dynamically registered client of the linked
   * family claims the owner's pending link. The connection then binds to that exact
   * client ID forever; another client of the same family needs a new link.
   */
  async claim(
    identity: string,
    family: string,
    client: { id: string; name: string; host: string; issuedAt: number },
    signal?: AbortSignal,
  ) {
    const lua =
      "local id = redis.call('GET', KEYS[1])\nif not id then return 0 end\nlocal raw = redis.call('GET', ARGV[1] .. id)\nif not raw then return 0 end\nlocal c = cjson.decode(raw)\nif c.revoked or c.identity ~= ARGV[7] or c.clientId ~= ARGV[3] or not c.pendingUntil or tonumber(c.pendingUntil) < tonumber(ARGV[4]) or tonumber(ARGV[8]) < tonumber(c.createdAt) then return 0 end\nlocal old = redis.call('GET', KEYS[2])\nif old then\n local prior = redis.call('GET', ARGV[1] .. old)\n if not prior or not cjson.decode(prior).revoked then return 0 end\nend\nc.clientId = ARGV[2]\nc.pendingUntil = nil\nc.clientName = ARGV[5]\nc.clientHost = ARGV[6]\nredis.call('SET', ARGV[1] .. id, cjson.encode(c))\nredis.call('SET', KEYS[2], id)\nredis.call('DEL', KEYS[1])\nreturn id";
    const id = await this.command(
      [
        "EVAL",
        lua,
        2,
        this.key("binding", identityKey(identity, "pending:" + family)),
        this.key("binding", identityKey(identity, client.id)),
        this.key("connection", ""),
        client.id,
        "pending:" + family,
        Math.floor(Date.now() / 1000),
        client.name,
        client.host,
        identity,
        client.issuedAt,
      ],
      signal,
    );
    return typeof id === "string" ? this.connection(id, signal) : null;
  }
  /** Revoking a connection also ends every saker.fit token issued for it. */
  async revoke(id: string, owner: string) {
    const lua =
      "local raw = redis.call('GET', KEYS[1])\nif not raw then return 0 end\nlocal c = cjson.decode(raw)\nif c.owner ~= ARGV[1] then return 0 end\nc.revoked = true\nredis.call('SET', KEYS[1], cjson.encode(c))\nredis.call('DEL', KEYS[2])\nreturn 1";
    await this.command(["EVAL", lua, 2, this.key("connection", id), this.key("oauth-grant", id), owner]);
  }
  async rateLimit(key: string, signal?: AbortSignal) {
    // "account-day:" is a 24-hour ceiling per account, so a few busy accounts
    // cannot use up the shared per-minute capacity all day.
    const daily = key.startsWith("account-day:");
    const lua =
      "local n = redis.call('INCR', KEYS[1])\nif n == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end\nreturn n";
    const result = await this.command(
      [
        "EVAL",
        lua,
        1,
        this.key("rate", createHash("sha256").update(key).digest("hex")),
        daily ? 86_400 : 60,
      ],
      signal,
    );
    const limit = daily ? ACCOUNT_DAILY_REQUEST_LIMIT
      : key === "authorized-capacity" ? 600
      : ["source:", "account:", "delegation-account:"].some(prefix => key.startsWith(prefix)) ? 120 : 60;
    return typeof result === "number" && result <= limit;
  }
  /**
   * A fixed-window counter with an explicit limit. Like rateLimit, a Redis
   * failure throws, so callers answer 503 instead of counting per instance.
   */
  async withinLimit(key: string, limit: number, windowSeconds: number, signal?: AbortSignal) {
    const lua =
      "local n = redis.call('INCR', KEYS[1])\nif n == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end\nreturn n";
    const result = await this.command(
      ["EVAL", lua, 1, this.key("rate", createHash("sha256").update(windowSeconds + ":" + key).digest("hex")), windowSeconds],
      signal,
    );
    return typeof result === "number" && result <= limit;
  }
  /** True when the withinLimit counter for this key is already past `limit` (reads, never counts). */
  async limitReached(key: string, limit: number, windowSeconds: number, signal?: AbortSignal) {
    const value = await this.command(
      ["GET", this.key("rate", createHash("sha256").update(windowSeconds + ":" + key).digest("hex"))],
      signal,
    );
    const count = typeof value === "string" ? Number(value) : typeof value === "number" ? value : 0;
    return Number.isFinite(count) && count >= limit;
  }
  async bindingMatches(connection: Connection) {
    return (await this.command(["GET", this.key("binding", identityKey(connection.identity, connection.clientId))])) === connection.id;
  }
  async markVerified(c: Connection, signal?: AbortSignal) {
    const lua = "local raw=redis.call('GET',KEYS[1])\nif not raw then return 0 end\nlocal c=cjson.decode(raw)\nif c.revoked or c.owner~=ARGV[1] or c.clientId~=ARGV[2] then return 0 end\nredis.call('SET',KEYS[2],ARGV[3],'EX',3600)\nreturn 1";
    await this.command(["EVAL", lua, 2, this.key("connection", c.id), this.key("verified", c.id), c.owner, c.clientId, Date.now()], signal);
  }
  async verifiedAt(id: string) {
    const value = await this.command(["GET", this.key("verified", id)]);
    const number = typeof value === "string" ? Number(value) : NaN;
    return Number.isSafeInteger(number) && number > 0 && number <= Date.now() ? new Date(number).toISOString() : null;
  }
  seal(value: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv(
      "aes-256-gcm",
      Buffer.from(this.config.encryptionKey, "hex"),
      iv,
    );
    const body = Buffer.concat([
      cipher.update(JSON.stringify(value), "utf8"),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
  }
  unseal<T>(value: string): T {
    const bytes = Buffer.from(value, "base64url");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(this.config.encryptionKey, "hex"),
      bytes.subarray(0, 12),
      { authTagLength: 16 }, // A shortened tag is refused, not half checked.
    );
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        cipher.update(bytes.subarray(28)),
        cipher.final(),
      ]).toString("utf8"),
    ) as T;
  }
  async savePreview(c: Connection, preview: StoredPreview, signal?: AbortSignal) {
    const seconds = Math.min(
      900,
      Math.floor((Date.parse(preview.expires_at) - Date.now()) / 1000),
    );
    if (seconds <= 0) throw new Error("Preview expired");
    const lua = "local raw=redis.call('GET',KEYS[1])\nif not raw then return 0 end\nlocal c=cjson.decode(raw)\nif c.revoked or c.owner~=ARGV[1] or c.clientId~=ARGV[2] then return 0 end\nredis.call('SET',KEYS[2],ARGV[3],'EX',ARGV[4],'NX')\nredis.call('SADD',KEYS[3],KEYS[2])\nreturn 1";
    const saved = await this.command(["EVAL", lua, 3, this.key("connection", c.id), this.key("preview", c.id + ":" + preview.preview_id), this.key("content", c.id), c.owner, c.clientId, JSON.stringify(this.seal(preview)), seconds], signal);
    if (saved !== 1) throw new Error("Preview connection unavailable");
  }
  async preview(connectionId: string, previewId: string) {
    const raw = await this.get<string>(
      this.key("preview", connectionId + ":" + previewId),
    );
    return raw ? this.unseal<StoredPreview>(raw) : null;
  }
  /**
   * Records the owner's approval of a live preview. The approval lives exactly
   * as long as the preview it approves (at most 15 minutes), never longer.
   */
  async approve(c: Connection, preview: StoredPreview) {
    const lua =
      "local raw = redis.call('GET', KEYS[1])\nif not raw then return 0 end\nlocal c = cjson.decode(raw)\nif c.revoked or c.owner ~= ARGV[1] then return 0 end\nlocal ttl = redis.call('TTL', KEYS[2])\nif ttl <= 0 then return 0 end\nif ttl > tonumber(ARGV[2]) then ttl = tonumber(ARGV[2]) end\nif not redis.call('SET', KEYS[3], ARGV[1], 'NX', 'EX', ttl) and redis.call('GET', KEYS[3]) ~= ARGV[1] then return 0 end\nredis.call('SADD',KEYS[4],KEYS[3])\nreturn 1";
    const result = await this.command([
      "EVAL",
      lua,
      4,
      this.key("connection", c.id),
      this.key("preview", c.id + ":" + preview.preview_id),
      this.key("approval", c.id + ":" + preview.preview_id),
      this.key("content", c.id),
      c.owner,
      APPROVAL_MAX_SECONDS,
    ]);
    return result === 1;
  }
  async approved(c: Connection, id: string, signal?: AbortSignal) {
    const live = await this.connection(c.id, signal);
    return (
      !!live &&
      !live.revoked &&
      live.owner === c.owner &&
      live.clientId === c.clientId &&
      (await this.command(
        ["GET", this.key("approval", c.id + ":" + id)],
        signal,
      )) === c.owner
    );
  }
  /** Exact manifest only. Called solely by the confirmed durable account-deletion workflow. */
  async retireForDeletedAccount(owner: string, deletionRequestId: string, id: string, previewIds: string[]) {
    z.uuid().parse(owner); z.uuid().parse(deletionRequestId); z.uuid().parse(id);
    z.array(z.uuid()).max(1000).parse(previewIds);
    const record = await this.get<Record<string, unknown>>(this.key("connection", id));
    if (!record) return;
    const deletion = createHash("sha256").update(JSON.stringify([owner, deletionRequestId])).digest("hex");
    const ownerHash = createHash("sha256").update(owner).digest("hex");
    if (record.owner !== owner && !(record.revoked === true && record.ownerHash === ownerHash)) throw new Error("Cleanup owner mismatch");
    const identity = z.string().regex(/^[a-f0-9]{64}$/).parse(record.identity);
    const previewPrefix = this.key("preview", id + ":"); const approvalPrefix = this.key("approval", id + ":");
    const grantKey = this.key("oauth-grant", id);
    const validContentKey = (key: string) => key === grantKey || (key.startsWith(previewPrefix) && z.uuid().safeParse(key.slice(previewPrefix.length)).success) || (key.startsWith(approvalPrefix) && z.uuid().safeParse(key.slice(approvalPrefix.length)).success);
    // Retirement and exact connection-local deletion commit together; retry is bound to the deletion request.
    const lua = "local raw=redis.call('GET',KEYS[1])\nif not raw then return 1 end\nlocal c=cjson.decode(raw)\nif c.owner~=ARGV[1] and not(c.revoked and c.ownerHash==ARGV[3]) then return 0 end\nlocal identity=redis.call('GET',KEYS[2])\nif identity and identity~=ARGV[1] and identity~='retired' then return 0 end\nredis.call('SET',KEYS[2],'retired')\nredis.call('SET',KEYS[1],cjson.encode({revoked=true,identity=c.identity,deletion=ARGV[2],ownerHash=ARGV[3]}))\nfor i=4,#KEYS do redis.call('DEL',KEYS[i]) end\nfor i=5,#KEYS do redis.call('SREM',KEYS[3],KEYS[i]) end\nif redis.call('SCARD',KEYS[3])==0 then redis.call('DEL',KEYS[3]) end\nreturn 1";
    const removeBatch = async (content: string[]) => {
      if (content.some(key => !validContentKey(key))) throw new Error("Invalid cleanup manifest");
      const result = await this.command(["EVAL", lua, 4 + content.length, this.key("connection", id), this.key("identity", identity), this.key("content", id), this.key("verified", id), ...content, owner, deletion, ownerHash]);
      if (result !== 1) throw new Error("Cleanup owner mismatch");
    };
    await removeBatch([...new Set(previewIds.flatMap(previewId => [previewPrefix + previewId, approvalPrefix + previewId]))]);
    // Iterate only this manifest-authorized connection's index, never the Redis namespace.
    // Restart after removing a batch; retries make progress even if a request is interrupted.
    let cursor = "0";
    for (let pass = 0; pass < 1000; pass++) {
      const [next, content] = z.tuple([z.string().regex(/^\d{1,20}$/), z.array(z.string()).max(1000)]).parse(await this.command(["SSCAN", this.key("content", id), cursor, "COUNT", 100]));
      if (content.length) { await removeBatch(content); cursor = "0"; }
      else if (next === "0") return;
      else cursor = next;
    }
    throw new Error("Cleanup batch incomplete; retry the confirmed deletion");
  }
}
const retiredSchema = z.strictObject({ revoked: z.literal(true), identity: z.string().regex(/^[a-f0-9]{64}$/), deletion: z.string().regex(/^[a-f0-9]{64}$/), ownerHash: z.string().regex(/^[a-f0-9]{64}$/) });
