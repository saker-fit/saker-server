import type { Pool } from 'pg';
import type { AuthenticatedPrincipal } from './protocol.js';
import type { PostgrestRpc } from './postgrest-rpc.js';
import { ApiError } from './errors.js';
import { scopeDenied } from './permissions.js';
import type { SemanticRead, SemanticStore } from './semantic.js';

export interface ConnectStore {
  isReady?(): Promise<boolean>;
  call(
    principal: AuthenticatedPrincipal,
    action: string,
    body: unknown,
  ): Promise<unknown>;
  connections(
    principal: AuthenticatedPrincipal,
    action: string,
    body: unknown,
  ): Promise<unknown>;
  change?(
    principal: AuthenticatedPrincipal,
    action: 'preview' | 'apply' | 'status',
    body: unknown,
  ): Promise<unknown>;
}
export interface DelegatedExecutor {
  isReady?(): Promise<boolean>;
  execute(
    principal: AuthenticatedPrincipal,
    action: string,
    body: unknown,
  ): Promise<unknown>;
}
export class PgDelegatedExecutor implements DelegatedExecutor {
  public constructor(private readonly pool: Pick<Pool, 'query'>) {}
  public async isReady(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        this.pool.query<{ safe: boolean }>(restrictedSemanticRoleQuery),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Readiness timeout')),
            2500,
          );
          timer.unref();
        }),
      ]);
      return result.rows[0]?.safe === true;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  public async execute(
    p: AuthenticatedPrincipal,
    action: string,
    body: unknown,
  ): Promise<unknown> {
    const d = p.delegation;
    if (d === undefined) throw scopeDenied();
    try {
      const result = await this.pool.query<{ result: unknown }>(
        'select saker_semantic.execute($1,$2::uuid,$3,$4,$5,$6::jsonb,$7::uuid) as result',
        [
          d.issuer,
          p.subject,
          d.clientId,
          d.audience,
          action,
          JSON.stringify(body),
          d.approvedPreviewId ?? null,
        ],
      );
      if (result.rows.length !== 1) throw new Error('Invalid result');
      return result.rows[0]?.result;
    } catch (error) {
      throw connectDatabaseError(error);
    }
  }
}
export function connectDatabaseError(error: unknown): ApiError {
  const code: unknown =
    error !== null && typeof error === 'object'
      ? Reflect.get(error, 'code')
      : undefined;
  if (code === '42501') return scopeDenied();
  if (code === 'PA429')
    return new ApiError(
      429,
      'preview_limit',
      'rate_limited',
      'Too many pending previews. Retry after they expire.',
      { retryAfterSeconds: 900 },
    );
  const known: Record<string, [number, string]> = {
    PA409: [409, 'plan_conflict'],
    PA404: [404, 'not_found'],
    PA410: [410, 'preview_expired'],
    PA422: [422, 'domain_unavailable'],
    '22023': [400, 'invalid_request'],
    '22P02': [400, 'invalid_request'],
    '23514': [400, 'invalid_request'],
  };
  const mapped = typeof code === 'string' ? known[code] : undefined;
  return mapped === undefined
    ? new ApiError(
        503,
        'semantic_dependency_unavailable',
        'retryable_transport',
        'Application storage is unavailable.',
      )
    : new ApiError(
        mapped[0],
        mapped[1],
        'permanent_request',
        'The plan request could not be applied.',
      );
}
export class SemanticConnectStore implements ConnectStore, SemanticStore {
  public constructor(
    private readonly firstParty: SemanticStore,
    private readonly rpc: PostgrestRpc,
    private readonly delegated?: DelegatedExecutor,
  ) {}
  public async isReady(): Promise<boolean> {
    return (await this.delegated?.isReady?.()) === true;
  }
  public async isPrimarySessionLive(
    principal: AuthenticatedPrincipal,
  ): Promise<boolean> {
    return (await this.firstParty.isPrimarySessionLive?.(principal)) === true;
  }
  public read(
    p: AuthenticatedPrincipal,
    request: SemanticRead,
  ): Promise<unknown> {
    return p.delegation === undefined
      ? this.firstParty.read(p, request)
      : this.#external(p, 'read', request);
  }
  public me(p: AuthenticatedPrincipal): Promise<unknown> {
    return this.#external(p, 'me', {});
  }
  public call(
    p: AuthenticatedPrincipal,
    action: string,
    body: unknown,
  ): Promise<unknown> {
    return p.delegation === undefined
      ? this.rpc.callAuthenticated('saker_api_plan', p.accessToken, {
          p_action: action,
          p_body: body,
        })
      : this.#external(p, action, body);
  }
  // Delegated calls go through the semantic role's approval-bound actions;
  // the athlete's own session uses the first-party RPC.
  public change(
    p: AuthenticatedPrincipal,
    action: 'preview' | 'apply' | 'status',
    body: unknown,
  ): Promise<unknown> {
    return p.delegation === undefined
      ? this.rpc.callAuthenticated('saker_api_change', p.accessToken, {
          p_action: action,
          p_body: body,
        })
      : this.#external(p, 'change_' + action, body);
  }
  public connections(
    p: AuthenticatedPrincipal,
    action: string,
    body: unknown,
  ): Promise<unknown> {
    if (p.external !== undefined || p.delegation !== undefined)
      throw scopeDenied();
    return this.rpc.callAuthenticated('saker_ai_connections', p.accessToken, {
      p_action: action,
      p_body: body,
    });
  }
  #external(
    p: AuthenticatedPrincipal,
    action: string,
    body: unknown,
  ): Promise<unknown> {
    if (this.delegated === undefined)
      throw new ApiError(
        503,
        'capability_unavailable',
        'retryable_transport',
        'Connect AI is unavailable.',
      );
    return this.delegated.execute(p, action, body);
  }
}

// Startup and readiness check for the restricted saker_semantic login. `safe` is strict: the
// role must be exactly saker_semantic, hold no special attributes or memberships, have no USAGE
// on public, auth, storage or private, and be able to execute saker_semantic.execute.
//
// BE2-01 (round 2): pg_net reachability is reported separately in `net_reachable` and does NOT
// make the role unsafe. On Supabase, schema net and its functions and tables are owned by
// supabase_admin with PUBLIC grants that the project's own roles cannot revoke, so a strict
// check could never pass and every deploy would fail to start. The exposure (outbound HTTP
// from the database and the pg_net request queue) stays open until Supabase revokes the PUBLIC
// grants; until then warnIfSemanticRoleReachesNet logs it loudly at every startup.
export const restrictedSemanticRoleQuery = `select current_user='saker_semantic'
  and not rolsuper and not rolbypassrls and not rolcreaterole
  and not rolcreatedb and not rolreplication
  and not exists(select 1 from pg_auth_members where member=r.oid)
  and not has_schema_privilege(current_user,'public','USAGE')
  and not has_schema_privilege(current_user,'auth','USAGE')
  and not has_schema_privilege(current_user,'storage','USAGE')
  and not has_schema_privilege(current_user,'private','USAGE')
  and has_function_privilege(current_user,
    'saker_semantic.execute(text,uuid,text,text,text,jsonb,uuid)','EXECUTE') as safe,
  (exists(select 1 from pg_namespace n where n.nspname='net'
      and has_schema_privilege(current_user,n.oid,'USAGE'))
    and (exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='net' and has_function_privilege(current_user,p.oid,'EXECUTE'))
      or exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='net' and c.relkind in ('r','v','m','p','f')
        and has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')))) as net_reachable
  from pg_roles r where rolname=current_user`;

export interface SemanticRoleCheck {
  safe?: boolean;
  net_reachable?: boolean;
}

let netWarningWritten = false;

/**
 * BE2-01: one structured warning per process when the saker_semantic role can reach pg_net.
 * Carries no connection string, host, role password or driver text.
 */
export function warnIfSemanticRoleReachesNet(
  row: SemanticRoleCheck | undefined,
  write: (line: string) => void = (line) => process.stderr.write(line),
): void {
  if (row?.net_reachable !== true || netWarningWritten) return;
  netWarningWritten = true;
  write(
    JSON.stringify({
      level: 'warn',
      code: 'saker_semantic_pg_net_reachable',
      finding: 'BE2-01',
      msg: 'SECURITY: the saker_semantic database role can use pg_net (schema net). Supabase must revoke PUBLIC USAGE on schema net and PUBLIC privileges on net functions and tables. Startup continues.',
    }) + '\n',
  );
}
