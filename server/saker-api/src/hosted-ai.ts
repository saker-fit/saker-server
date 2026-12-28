// Built-in AI for Saker Pro (ADR-0009 decisions 4, 5, 6 and 9; docs/release/HOSTED_AI_RUNBOOK.md).
//
// Routes, registered only when SAKER_HOSTED_AI_ENABLED=true (otherwise 404):
//   POST /v1/ai/messages    a non-streaming proxy of the Anthropic Messages API; 30/min per account
//   GET  /v1/ai/allowance   the caller's tier and percent of the monthly allowance used; 60/min
//   GET  /v1/ai/replies/:id the answer to an earlier message whose connection was lost; 60/min
//
// A message sent with a Saker-AI-Request id is finished and paid for even when the phone locks
// or loses its connection. Its answer stays in this process's memory for a short while
// (AiReplies), so the app collects it instead of asking, and paying, again.
//
// The first two need a first-party Supabase session (delegated and external tokens get 403) and answer
// CORS only for the Saker website origins. The messages route also needs Saker Pro (402
// pro_required), accepts only the request fields the app's Anthropic adapter sends
// (lib/services/ai/anthropic_provider.dart) and only the two ADR-0009 models, keeps the prompt
// under maximumPromptTokens (token-counting endpoint), reserves the worst-case fee in the
// ledger (migration 20261121110000) before calling Anthropic, and settles the real fee after.
// Anthropic's JSON reply is returned byte for byte, with Saker-AI-Allowance (percent used)
// and Saker-AI-Allowance-Tier headers.
//
// On a self-hosted server the operator can point the same routes at their own model server
// instead of Anthropic (SAKER_LOCAL_AI_URL); see createLocalUpstream.
//
// The Anthropic key (ANTHROPIC_API_KEY) is held only here and sent only to api.anthropic.com.
// Nothing here logs or returns a prompt, reply, image, key or account id: counts, model,
// status and latency only.
import { randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { Pool } from 'pg';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  HookHandlerDoneFunction,
} from 'fastify';
import type { AuthVerifier } from './auth.js';
import {
  type BillingRuntime,
  selfHostCustomerFromAuthorization,
  selfHostRateKey,
} from './billing.js';
import {
  restrictedSemanticRoleQuery,
  type SemanticRoleCheck,
  warnIfSemanticRoleReachesNet,
} from './connect-store.js';
import { semanticDatabaseOptions } from './connect-runtime.js';
import { ByteGate, CallerLookups } from './load-limits.js';
import { ApiError, authenticationRequired } from './errors.js';
import { requireFirstParty } from './permissions.js';
import { authenticateRequest } from './request-auth.js';

export const hostedAiMessagesPath = '/v1/ai/messages';
export const hostedAiAllowancePath = '/v1/ai/allowance';
export const anthropicBaseUrl = 'https://api.anthropic.com';
/** Followed by the request id the app chose. */
export const hostedAiRepliesPath = '/v1/ai/replies';
/** A UUID the app makes for one message; see AiReplies. */
export const requestIdHeader = 'saker-ai-request';
export const allowanceHeader = 'saker-ai-allowance';
export const allowanceTierHeader = 'saker-ai-allowance-tier';

/** The only models the route forwards (ADR-0009 decision 5). */
export const hostedAiModels = [
  'claude-haiku-5-5',
  'claude-sonnet-5-5',
] as const;
export type HostedAiModel = (typeof hostedAiModels)[number];

/**
 * The largest max_tokens accepted: the app's plan builder sends 16,384
 * (aiPlanMaxOutputTokens, lib/services/ai/ai_plan_builder.dart) and every other caller less.
 * It also keeps one non-streaming reply well inside the upstream timeout below, and bounds
 * the worst-case reservation at about $0.16 of Sonnet output.
 */
export const maximumOutputTokens = 16_384;
/**
 * Prompt cap, counted with the token-counting endpoint. Claude Haiku 5.5 bills five times as
 * much above 100,000 prompt tokens (ADR-0009 decision 5); the count is an estimate, so the
 * cap leaves 2,000 tokens of room below that price step.
 */
export const maximumPromptTokens = 98_000;
/**
 * Request body cap, under Anthropic's 32 MB request limit: the total image cap below
 * (16 MiB decoded is 21.3 MiB of base64) plus the conversation text.
 */
export const maximumAiRequestBytes = 24 * 1024 * 1024;
/**
 * Bodies held in memory at once, for everyone and for one account. A request keeps its body
 * until it is answered, so without this a few accounts sending many large requests together
 * would run the server out of memory. The app sends one request at a time, up to a few MiB.
 */
export const maximumAiBytesInFlight = 2 * maximumAiRequestBytes;
const maximumAiRequestsInFlight = 200;
const maximumAiRequestsWaiting = 200;
const aiGateWaitMilliseconds = 10_000;
export const maximumAiRequestsPerAccount = 4;

/** Admits AI requests before their body is read. One per server, shared by both route sets. */
export class AiRequestGate {
  readonly #all = new ByteGate(
    maximumAiRequestsInFlight,
    maximumAiBytesInFlight,
    aiGateWaitMilliseconds,
    maximumAiRequestsWaiting,
  );
  readonly #accounts = new Map<string, { requests: number; bytes: number }>();

  /** A function that ends the request, to be called once it is answered or gone. */
  public async enter(account: string, bytes: number): Promise<() => void> {
    const mine = this.#accounts.get(account) ?? { requests: 0, bytes: 0 };
    if (
      mine.requests >= maximumAiRequestsPerAccount ||
      mine.bytes + bytes > maximumAiRequestBytes
    )
      throw new ApiError(
        429,
        'ai_requests_in_progress',
        'retryable_transport',
        'Wait for your other AI requests to finish.',
        { retryAfterSeconds: 10 },
      );
    mine.requests++;
    mine.bytes += bytes;
    this.#accounts.set(account, mine);
    const leave = () => {
      mine.requests--;
      mine.bytes -= bytes;
      if (mine.requests === 0) this.#accounts.delete(account);
    };
    const release = await this.#all.enter(bytes);
    if (release === null) {
      leave();
      throw upstreamUnavailable('ai_busy', 10);
    }
    return () => {
      release();
      leave();
    };
  }
}

/** A request's place in the AiRequestGate. */
interface AiPlace {
  readonly leave: () => void;
  working: boolean;
  closed: boolean;
}

/** How one message ended: Anthropic's reply, or the error to answer with. */
interface AiOutcome {
  /** The allowance to report in the headers, when it is known. */
  readonly state?: AllowanceState;
  readonly raw?: string;
  readonly error?: unknown;
}

/** How long a finished answer waits for a phone that lost its connection. */
export const replyKeptMilliseconds = 30 * 60_000;
export const maximumReplyBytesKept = 32 * 1024 * 1024;
/** One wait for a running answer; the app asks again, so a dead connection shows quickly. */
export const replyWaitMilliseconds = 20_000;

/**
 * Messages in progress and recently finished, by account and request id, so an answer that was
 * paid for is not lost with the connection. Memory only: nothing is written anywhere, a restart
 * forgets everything, and with more than one instance a phone could ask the wrong one.
 */
export class AiReplies {
  readonly #entries = new Map<
    string,
    { readonly outcome: Promise<AiOutcome>; bytes?: number }
  >();
  #bytes = 0;

  public constructor(
    private readonly keptMilliseconds = replyKeptMilliseconds,
    private readonly maximumBytes = maximumReplyBytesKept,
  ) {}

  /** Starts [run], or joins the same message when it was already sent. */
  public start(
    account: string,
    id: string,
    run: () => Promise<AiOutcome>,
  ): Promise<AiOutcome> {
    const key = `${account}:${id}`;
    const known = this.#entries.get(key);
    if (known !== undefined) return known.outcome;
    const entry: { outcome: Promise<AiOutcome>; bytes?: number } = {
      outcome: run(),
    };
    this.#entries.set(key, entry);
    void entry.outcome.then((outcome) => {
      entry.bytes = Buffer.byteLength(outcome.raw ?? '');
      this.#bytes += entry.bytes;
      // The oldest finished answers make room first.
      for (const [other, { bytes }] of this.#entries) {
        if (this.#bytes <= this.maximumBytes) break;
        if (bytes !== undefined) this.#forget(other);
      }
      setTimeout(() => {
        this.#forget(key);
      }, this.keptMilliseconds).unref();
    });
    return entry.outcome;
  }

  public find(account: string, id: string): Promise<AiOutcome> | undefined {
    return this.#entries.get(`${account}:${id}`)?.outcome;
  }

  #forget(key: string): void {
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    this.#entries.delete(key);
    this.#bytes -= entry.bytes ?? 0;
  }
}

/**
 * Images per request, counting photos replayed from earlier turns of the same chat: a photo
 * food chat sends its photos again with every follow-up, at most 3 per turn
 * (maxAiImagesPerTurn). 20 leaves room for several such turns.
 */
export const maximumImagesPerRequest = 20;
/** 4 MiB decoded per image (maxAiImageBytes in lib/services/ai/ai_model_provider.dart). */
export const maximumImageBase64Characters = 5_592_408;
/**
 * Decoded bytes of all images in one request: four photos at the app's 4 MiB ceiling, or
 * about twenty of the 1024-pixel JPEGs the app actually sends (under 0.5 MiB each), and with
 * the text still inside maximumAiRequestBytes. Image tokens need no separate estimate: the
 * token-counting call counts the base64 images, so the prompt cap and the worst-case
 * reservation already include them.
 */
export const maximumImageBytesPerRequest = 16 * 1024 * 1024;
/** Under the app's 300-second provider timeout, so the app always gets an answer. */
export const upstreamTimeoutMilliseconds = 240_000;
export const countTimeoutMilliseconds = 15_000;
/** Browser origins of the Saker website (saker_website docs/APP_DOMAIN_ROUTING.md). */
export const hostedAiCorsOrigins: ReadonlySet<string> = new Set([
  'https://saker.fit',
  'https://app.saker.fit',
]);

// ---------------------------------------------------------------------------
// Prices

interface Rates {
  readonly input: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly cacheRead: number;
  readonly output: number;
}

/**
 * Anthropic first-party list prices in micro-USD per million tokens, as of 2026-11-15.
 * Source: https://platform.claude.com/docs/en/about-claude/pricing ("Model pricing" and
 * "Long context pricing"), re-read on 2026-11-15. Claude Haiku 5.5 prices a request whose
 * prompt (input plus cache reads plus cache writes) is over 100,000 tokens at the higher row.
 * Re-verify before changing a number, and keep this date current.
 */
export const pricesAsOf = '2026-11-15';
export const modelPrices: Readonly<
  Record<
    HostedAiModel,
    {
      readonly standard: Rates;
      readonly longPrompt?: {
        readonly overTokens: number;
        readonly rates: Rates;
      };
    }
  >
> = {
  'claude-haiku-5-5': {
    // $0.10 in, $0.125 5-minute cache write, $0.20 1-hour write, $0.01 cache read, $0.50 out.
    standard: {
      input: 100_000,
      cacheWrite5m: 125_000,
      cacheWrite1h: 200_000,
      cacheRead: 10_000,
      output: 500_000,
    },
    // Prompts over 100,000 tokens: $0.50 / $0.625 / $1 / $0.05 / $2.50.
    longPrompt: {
      overTokens: 100_000,
      rates: {
        input: 500_000,
        cacheWrite5m: 625_000,
        cacheWrite1h: 1_000_000,
        cacheRead: 50_000,
        output: 2_500_000,
      },
    },
  },
  'claude-sonnet-5-5': {
    // $2 in, $2.50 5-minute cache write, $4 1-hour write, $0.10 cache read, $10 out.
    standard: {
      input: 2_000_000,
      cacheWrite5m: 2_500_000,
      cacheWrite1h: 4_000_000,
      cacheRead: 100_000,
      output: 10_000_000,
    },
  },
};

export interface TokenUsage {
  /** Uncached input tokens (usage.input_tokens). */
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
}

function ratesFor(model: HostedAiModel, promptTokens: number): Rates {
  const price = modelPrices[model];
  return price.longPrompt !== undefined &&
    promptTokens > price.longPrompt.overTokens
    ? price.longPrompt.rates
    : price.standard;
}

/** The fee Anthropic bills for one reply, in micro-USD, rounded up. */
export function feeMicroUsd(model: HostedAiModel, usage: TokenUsage): number {
  const rates = ratesFor(
    model,
    usage.input + usage.cacheRead + usage.cacheWrite5m + usage.cacheWrite1h,
  );
  const total =
    usage.input * rates.input +
    usage.output * rates.output +
    usage.cacheRead * rates.cacheRead +
    usage.cacheWrite5m * rates.cacheWrite5m +
    usage.cacheWrite1h * rates.cacheWrite1h;
  return Math.ceil(total / 1_000_000);
}

/**
 * The most one request can cost: every counted prompt token (plus 5% and 256 tokens for
 * count drift) at the dearer of the input and 5-minute cache-write prices, and max_tokens of
 * output. The route refuses 1-hour cache writes, so 5-minute writes are the dearest input.
 */
export function worstCaseMicroUsd(
  model: HostedAiModel,
  countedPromptTokens: number,
  maxTokens: number,
): number {
  const prompt = Math.ceil(countedPromptTokens * 1.05) + 256;
  const rates = ratesFor(model, prompt);
  return Math.ceil(
    (prompt * Math.max(rates.input, rates.cacheWrite5m) +
      maxTokens * rates.output) /
      1_000_000,
  );
}

// ---------------------------------------------------------------------------
// Settings

export interface HostedAiSettings {
  readonly enabled: boolean;
  readonly anthropicApiKey?: string;
  readonly dailyBudgetMicroUsd?: number;
  /**
   * A self-hosted server whose operator supplies the Anthropic key
   * (SAKER_OPERATOR_AI_ENABLED=true): every account on the server may use the AI, there is
   * no Saker Pro check and no per-account allowance, and the only limit is the server's
   * daily budget.
   */
  readonly operatorKey?: boolean;
  /**
   * The operator runs their own model instead (SAKER_LOCAL_AI_URL and SAKER_LOCAL_AI_MODEL):
   * nothing is sent to Anthropic, nothing costs money and no Anthropic key is needed.
   */
  readonly local?: LocalAiSettings;
}

/** A model server that speaks the Anthropic Messages API, such as Ollama, LM Studio or vLLM. */
export interface LocalAiSettings {
  /** Its address without /v1, for example http://host.docker.internal:11434. */
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey?: string;
}

function loadLocalAiSettings(
  env: NodeJS.ProcessEnv,
): LocalAiSettings | undefined {
  const address = env.SAKER_LOCAL_AI_URL?.trim() ?? '';
  const model = env.SAKER_LOCAL_AI_MODEL?.trim() ?? '';
  const apiKey = env.SAKER_LOCAL_AI_KEY?.trim() ?? '';
  if (address === '' && model === '') return undefined;
  let url: URL | undefined;
  try {
    url = new URL(address);
  } catch {
    url = undefined;
  }
  if (
    url === undefined ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== ''
  )
    throw new Error(
      'SAKER_LOCAL_AI_URL must be an address such as http://host.docker.internal:11434.',
    );
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model))
    throw new Error(
      'SAKER_LOCAL_AI_MODEL must be the name of a model on that server, such as qwen3:14b.',
    );
  if (apiKey !== '' && !/^[\x21-\x7e]{1,512}$/.test(apiKey))
    throw new Error('SAKER_LOCAL_AI_KEY is not usable.');
  return Object.freeze({
    // The path of an OpenAI-style address (".../v1") is accepted too.
    baseUrl: url.origin + url.pathname.replace(/\/+$/, '').replace(/\/v1$/, ''),
    model,
    ...(apiKey === '' ? {} : { apiKey }),
  });
}

export function loadHostedAiSettings(
  env: NodeJS.ProcessEnv = process.env,
): HostedAiSettings {
  const flag = env.SAKER_HOSTED_AI_ENABLED;
  if (flag !== undefined && flag !== 'true' && flag !== 'false')
    throw new Error('SAKER_HOSTED_AI_ENABLED must be true or false.');
  const operatorFlag = env.SAKER_OPERATOR_AI_ENABLED;
  if (
    operatorFlag !== undefined &&
    operatorFlag !== 'true' &&
    operatorFlag !== 'false'
  )
    throw new Error('SAKER_OPERATOR_AI_ENABLED must be true or false.');
  const operatorKey = operatorFlag === 'true';
  if (operatorKey && flag === 'true')
    throw new Error(
      'Set SAKER_OPERATOR_AI_ENABLED or SAKER_HOSTED_AI_ENABLED, not both.',
    );
  if (flag !== 'true' && !operatorKey) return Object.freeze({ enabled: false });
  const local = operatorKey ? loadLocalAiSettings(env) : undefined;
  if (local !== undefined)
    return Object.freeze({ enabled: true, operatorKey: true, local });
  const key = env.ANTHROPIC_API_KEY?.trim() ?? '';
  // Never echo the value in an error.
  if (!/^sk-ant-[A-Za-z0-9_-]{16,256}$/.test(key))
    throw new Error('ANTHROPIC_API_KEY must be an Anthropic API key.');
  const budget = env.SAKER_AI_DAILY_BUDGET_USD?.trim() ?? '';
  if (!/^[0-9]{1,4}(?:\.[0-9]{1,2})?$/.test(budget))
    throw new Error(
      'SAKER_AI_DAILY_BUDGET_USD must be a dollar amount such as 5 or 2.50.',
    );
  const micro = Math.round(Number(budget) * 1_000_000);
  if (micro <= 0 || micro > 1_000_000_000)
    throw new Error(
      'SAKER_AI_DAILY_BUDGET_USD must be more than 0 and at most 1000.',
    );
  return Object.freeze({
    enabled: true,
    anthropicApiKey: key,
    dailyBudgetMicroUsd: micro,
    ...(operatorKey ? { operatorKey: true } : {}),
  });
}

// ---------------------------------------------------------------------------
// Ledger seam (saker_semantic.ai_* in migration 20261121110000)

export type AllowanceTier = 'full' | 'haiku_only' | 'daily' | 'exhausted';
export interface AllowanceState {
  readonly tier: AllowanceTier;
  readonly percentUsed: number;
}
export type ReserveStatus =
  | 'reserved'
  | 'allowance_sonnet_exhausted'
  | 'allowance_exhausted'
  | 'allowance_request_too_large'
  | 'service_budget_reached'
  | 'service_paused'
  | 'unknown_user';
/** "ok" from a precheck, "reserved" from a reservation, or a refusal. */
export type PrecheckStatus = Exclude<ReserveStatus, 'reserved'> | 'ok';
export interface PrecheckResult extends AllowanceState {
  readonly status: PrecheckStatus;
}
export interface ReserveResult extends AllowanceState {
  readonly status: ReserveStatus;
  readonly reservationId?: string;
}
export interface LedgerUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costMicroUsd: number;
}
export interface HostedAiStore {
  /** Cheap early refusal (pause, global budget, tier) before a token-count call. */
  precheck(
    userId: string,
    model: HostedAiModel,
    dailyBudgetMicroUsd: number,
  ): Promise<PrecheckResult>;
  reserve(
    userId: string,
    model: HostedAiModel,
    worstMicroUsd: number,
    dailyBudgetMicroUsd: number,
  ): Promise<ReserveResult>;
  settle(
    reservationId: string,
    userId: string,
    model: HostedAiModel,
    usage: LedgerUsage,
  ): Promise<AllowanceState>;
  release(reservationId: string, userId: string): Promise<AllowanceState>;
  allowance(userId: string): Promise<AllowanceState>;
}

interface Queryable {
  query(
    text: string,
    values: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}

function ledgerUnavailable(): ApiError {
  return new ApiError(
    503,
    'ai_ledger_unavailable',
    'retryable_transport',
    'Built-in AI is temporarily unavailable.',
    { retryAfterSeconds: 30 },
  );
}

const tiers: ReadonlySet<string> = new Set([
  'full',
  'haiku_only',
  'daily',
  'exhausted',
]);
const reserveStatuses: ReadonlySet<string> = new Set([
  'reserved',
  'allowance_sonnet_exhausted',
  'allowance_exhausted',
  'allowance_request_too_large',
  'service_budget_reached',
  'service_paused',
  'unknown_user',
]);
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function allowanceState(value: unknown): AllowanceState {
  const record = asRecord(value);
  const tier = record?.tier;
  const percent = record?.percent_used;
  if (
    typeof tier !== 'string' ||
    !tiers.has(tier) ||
    typeof percent !== 'number' ||
    !Number.isInteger(percent) ||
    percent < 0 ||
    percent > 100
  )
    throw ledgerUnavailable();
  return { tier: tier as AllowanceTier, percentUsed: percent };
}

/** Calls only the saker_semantic.ai_* functions, as the restricted saker_semantic role. */
export class PgHostedAiStore implements HostedAiStore {
  public constructor(private readonly db: Queryable) {}
  public async precheck(
    userId: string,
    model: HostedAiModel,
    dailyBudgetMicroUsd: number,
  ): Promise<PrecheckResult> {
    const result = asRecord(
      await this.#one(
        'select saker_semantic.ai_precheck($1::uuid,$2,$3::bigint) as result',
        [userId, model, dailyBudgetMicroUsd],
      ),
    );
    const status = result?.status;
    if (
      typeof status !== 'string' ||
      status === 'reserved' ||
      (status !== 'ok' && !reserveStatuses.has(status))
    )
      throw ledgerUnavailable();
    return { ...allowanceState(result), status: status as PrecheckStatus };
  }
  public async reserve(
    userId: string,
    model: HostedAiModel,
    worstMicroUsd: number,
    dailyBudgetMicroUsd: number,
  ): Promise<ReserveResult> {
    const result = asRecord(
      await this.#one(
        'select saker_semantic.ai_reserve($1::uuid,$2,$3::bigint,$4::bigint) as result',
        [userId, model, worstMicroUsd, dailyBudgetMicroUsd],
      ),
    );
    const status = result?.status;
    const id = result?.reservation_id;
    if (
      typeof status !== 'string' ||
      !reserveStatuses.has(status) ||
      (status === 'reserved' &&
        (typeof id !== 'string' || !uuidPattern.test(id)))
    )
      throw ledgerUnavailable();
    return {
      ...allowanceState(result),
      status: status as ReserveStatus,
      ...(status === 'reserved' ? { reservationId: id as string } : {}),
    };
  }
  public async settle(
    reservationId: string,
    userId: string,
    model: HostedAiModel,
    usage: LedgerUsage,
  ): Promise<AllowanceState> {
    const result = asRecord(
      await this.#one(
        'select saker_semantic.ai_settle($1::uuid,$2::uuid,$3,$4::bigint,$5::bigint,$6::bigint,$7::bigint,$8::bigint) as result',
        [
          reservationId,
          userId,
          model,
          usage.inputTokens,
          usage.outputTokens,
          usage.cacheReadTokens,
          usage.cacheWriteTokens,
          usage.costMicroUsd,
        ],
      ),
    );
    return allowanceState(result);
  }
  public async release(
    reservationId: string,
    userId: string,
  ): Promise<AllowanceState> {
    return allowanceState(
      await this.#one(
        'select saker_semantic.ai_release($1::uuid,$2::uuid) as result',
        [reservationId, userId],
      ),
    );
  }
  public async allowance(userId: string): Promise<AllowanceState> {
    return allowanceState(
      await this.#one(
        'select saker_semantic.ai_allowance($1::uuid) as result',
        [userId],
      ),
    );
  }
  async #one(text: string, values: unknown[]): Promise<unknown> {
    try {
      const result = await this.db.query(text, values);
      return result.rows[0]?.result ?? null;
    } catch {
      // Driver messages may echo values; never surface or log them.
      throw ledgerUnavailable();
    }
  }
}

export const hostedAiFunctionsQuery = `select ${[
  'saker_semantic.ai_precheck(uuid,text,bigint)',
  'saker_semantic.ai_reserve(uuid,text,bigint,bigint)',
  'saker_semantic.ai_settle(uuid,uuid,text,bigint,bigint,bigint,bigint,bigint)',
  'saker_semantic.ai_release(uuid,uuid)',
  'saker_semantic.ai_allowance(uuid)',
]
  .map(
    (signature) =>
      `has_function_privilege(current_user,'${signature}','EXECUTE')`,
  )
  .join(' and ')} as ready`;

/** Opens the restricted saker_semantic pool and checks the role and the ledger functions. */
export async function createPgHostedAiStore(
  databaseUrl: string | undefined,
  primaryIssuer?: URL,
): Promise<{ store: PgHostedAiStore; close: () => Promise<void> }> {
  const pool = new Pool({
    ...semanticDatabaseOptions(databaseUrl, primaryIssuer),
    max: 5,
  });
  pool.on('error', () => {
    /* Request errors are sanitized; never log driver messages. */
  });
  try {
    const role = await pool.query<SemanticRoleCheck>(
      restrictedSemanticRoleQuery,
    );
    warnIfSemanticRoleReachesNet(role.rows[0]);
    const functions = await pool.query<{ ready: boolean }>(
      hostedAiFunctionsQuery,
    );
    if (role.rows[0]?.safe !== true || functions.rows[0]?.ready !== true)
      throw new Error('Unsafe or missing hosted AI functions');
  } catch {
    await pool.end();
    throw new Error('Hosted AI ledger database is unavailable');
  }
  return { store: new PgHostedAiStore(pool), close: () => pool.end() };
}

// ---------------------------------------------------------------------------
// Anthropic upstream (official SDK)

export type HostedAiFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/**
 * The ledger of a self-hosted server that pays Anthropic with its operator's own key.
 *
 * There is no per-account allowance: the tier is always "full". The only limit is the
 * server's daily budget, counted here in memory per UTC day, with the worst-case fee of
 * every request in flight reserved first. A restart forgets the day's count, so the
 * operator's spend limit at Anthropic remains the hard cap.
 */
export class OperatorKeyAiStore implements HostedAiStore {
  private day = '';
  private spentMicroUsd = 0;
  private budgetMicroUsd = 0;
  private readonly reservations = new Map<string, number>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  private roll(): void {
    const today = this.now().toISOString().slice(0, 10);
    if (today === this.day) return;
    this.day = today;
    this.spentMicroUsd = 0;
    // Requests still in flight from yesterday keep their reservations until they settle.
  }

  private reservedMicroUsd(): number {
    let total = 0;
    for (const value of this.reservations.values()) total += value;
    return total;
  }

  private state(): AllowanceState {
    const percent =
      this.budgetMicroUsd <= 0
        ? 0
        : Math.round((this.spentMicroUsd / this.budgetMicroUsd) * 100);
    return { tier: 'full', percentUsed: Math.max(0, Math.min(100, percent)) };
  }

  precheck(
    _userId: string,
    _model: HostedAiModel,
    dailyBudgetMicroUsd: number,
  ): Promise<PrecheckResult> {
    this.roll();
    this.budgetMicroUsd = dailyBudgetMicroUsd;
    const reached =
      this.spentMicroUsd + this.reservedMicroUsd() >= dailyBudgetMicroUsd;
    return Promise.resolve({
      status: reached ? 'service_budget_reached' : 'ok',
      ...this.state(),
    });
  }

  reserve(
    _userId: string,
    _model: HostedAiModel,
    worstMicroUsd: number,
    dailyBudgetMicroUsd: number,
  ): Promise<ReserveResult> {
    this.roll();
    this.budgetMicroUsd = dailyBudgetMicroUsd;
    if (
      this.spentMicroUsd + this.reservedMicroUsd() + worstMicroUsd >
      dailyBudgetMicroUsd
    )
      return Promise.resolve({
        status: 'service_budget_reached',
        ...this.state(),
      });
    const reservationId = randomUUID();
    this.reservations.set(reservationId, worstMicroUsd);
    return Promise.resolve({
      status: 'reserved',
      reservationId,
      ...this.state(),
    });
  }

  settle(
    reservationId: string,
    _userId: string,
    _model: HostedAiModel,
    usage: LedgerUsage,
  ): Promise<AllowanceState> {
    this.roll();
    this.reservations.delete(reservationId);
    this.spentMicroUsd += Math.max(0, usage.costMicroUsd);
    return Promise.resolve(this.state());
  }

  release(reservationId: string, _userId: string): Promise<AllowanceState> {
    this.roll();
    this.reservations.delete(reservationId);
    return Promise.resolve(this.state());
  }

  allowance(_userId: string): Promise<AllowanceState> {
    this.roll();
    return Promise.resolve(this.state());
  }
}

export interface HostedAiUpstream {
  /** Prompt tokens for the request, from POST /v1/messages/count_tokens. */
  countTokens(body: Record<string, unknown>): Promise<number>;
  /**
   * The raw JSON text of a successful POST /v1/messages reply. Throws the SDK's errors, or
   * UpstreamBodyError when the reply's body could not be read after its headers arrived.
   */
  createMessage(body: Record<string, unknown>): Promise<string>;
}

/** The reply's headers arrived but its body could not be read: Anthropic may have billed. */
export class UpstreamBodyError extends Error {
  public constructor() {
    super('The AI provider reply could not be read.');
    this.name = 'UpstreamBodyError';
  }
}

/**
 * The Anthropic SDK with the server key, a fixed base URL (ANTHROPIC_BASE_URL and credential
 * profiles are never read), no redirects, no SDK logging, and no retries of a message (one
 * reservation covers one call; the app retries).
 */
export function createAnthropicUpstream(
  apiKey: string,
  fetch: HostedAiFetch,
): HostedAiUpstream {
  const client = new Anthropic({
    apiKey,
    baseURL: anthropicBaseUrl,
    fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
    logLevel: 'off',
    maxRetries: 0,
    timeout: upstreamTimeoutMilliseconds,
  });
  return {
    async countTokens(body) {
      const { max_tokens: _maxTokens, ...count } = body;
      const result = await client.messages.countTokens(
        count as unknown as Anthropic.MessageCountTokensParams,
        { timeout: countTimeoutMilliseconds, maxRetries: 1 },
      );
      return result.input_tokens;
    },
    async createMessage(body) {
      const response = await client.messages
        .create(body as unknown as Anthropic.MessageCreateParamsNonStreaming)
        .asResponse();
      try {
        return await response.text();
      } catch {
        throw new UpstreamBodyError();
      }
    },
  };
}

/** Rough prompt size for a model server without a token-counting endpoint. */
export function estimatePromptTokens(body: Record<string, unknown>): number {
  let images = 0;
  const text = JSON.stringify(body, (key, value: unknown) => {
    if (key === 'data' && typeof value === 'string' && value.length > 1_000) {
      images += 1;
      return '';
    }
    return value;
  });
  return Math.ceil(text.length / 4) + images * 1_500;
}

/**
 * The operator's own model server. The app keeps sending what it sends to Claude; this
 * changes only what such servers do not support (docs.ollama.com/api/anthropic-compatibility):
 * the model name is the operator's, prompt-cache markers and tool_choice are dropped, and the
 * model's thinking is left out of the reply, because it carries no signature to send back.
 */
export function createLocalUpstream(
  settings: LocalAiSettings,
  fetch: HostedAiFetch,
): HostedAiUpstream {
  const client = new Anthropic({
    // Local servers ignore the key, but the SDK requires one.
    apiKey: settings.apiKey ?? 'local',
    baseURL: settings.baseUrl,
    fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
    logLevel: 'off',
    maxRetries: 0,
    timeout: upstreamTimeoutMilliseconds,
  });
  return {
    countTokens: (body) => Promise.resolve(estimatePromptTokens(body)),
    async createMessage(body) {
      const { tool_choice: choice, tools, ...rest } = body;
      const noTools = asRecord(choice)?.type === 'none';
      const request = JSON.parse(
        JSON.stringify(
          {
            ...rest,
            model: settings.model,
            ...(tools === undefined || noTools ? {} : { tools }),
          },
          (key, value: unknown) =>
            key === 'cache_control' || key === 'strict' ? undefined : value,
        ),
      ) as Anthropic.MessageCreateParamsNonStreaming;
      const response = await client.messages.create(request).asResponse();
      let raw: string;
      try {
        raw = await response.text();
      } catch {
        throw new UpstreamBodyError();
      }
      try {
        const reply = asRecord(JSON.parse(raw));
        if (reply === null || !Array.isArray(reply.content)) return raw;
        reply.content = (reply.content as unknown[]).filter((block) => {
          const type = asRecord(block)?.type;
          return type !== 'thinking' && type !== 'redacted_thinking';
        });
        return JSON.stringify(reply);
      } catch {
        return raw;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Request validation: only what the app's Anthropic adapter sends

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function invalid(
  code = 'invalid_ai_request',
  message = 'The AI request is malformed.',
): ApiError {
  return new ApiError(400, code, 'permanent_request', message);
}

const topLevelFields: ReadonlySet<string> = new Set([
  'model',
  'max_tokens',
  'system',
  'messages',
  'tools',
  'tool_choice',
  'cache_control',
]);

interface Budget {
  images: number;
  imageBytes: number;
  cacheMarkers: number;
}

function only(
  record: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(record))
    if (!allowed.includes(key)) throw invalid();
}

function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum) throw invalid();
  return value;
}

function cacheControl(value: unknown, budget: Budget): void {
  if (value === undefined) return;
  const record = asRecord(value);
  if (record?.type !== 'ephemeral') throw invalid();
  only(record, ['type', 'ttl']);
  // 1-hour writes cost twice the input price; the app uses the 5-minute default.
  if (record.ttl !== undefined && record.ttl !== '5m') throw invalid();
  budget.cacheMarkers += 1;
  if (budget.cacheMarkers > 4) throw invalid();
}

function textBlock(value: Record<string, unknown>, budget: Budget): void {
  only(value, ['type', 'text', 'cache_control', 'citations']);
  text(value.text, 400_000);
  // Replies carry "citations": null; the route sends no documents, so none can be real.
  if (value.citations !== undefined && value.citations !== null)
    throw invalid();
  cacheControl(value.cache_control, budget);
}

const imageTypes: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

function imageBlock(value: Record<string, unknown>, budget: Budget): void {
  only(value, ['type', 'source', 'cache_control']);
  const source = asRecord(value.source);
  if (
    source?.type !== 'base64' ||
    typeof source.media_type !== 'string' ||
    !imageTypes.has(source.media_type) ||
    typeof source.data !== 'string' ||
    source.data.length === 0 ||
    source.data.length > maximumImageBase64Characters ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(source.data)
  )
    throw invalid();
  only(source, ['type', 'media_type', 'data']);
  const data = source.data;
  budget.images += 1;
  budget.imageBytes +=
    (data.length / 4) * 3 -
    (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
  if (
    budget.images > maximumImagesPerRequest ||
    budget.imageBytes > maximumImageBytesPerRequest
  )
    throw invalid('too_many_images', 'The AI request has too many images.');
  cacheControl(value.cache_control, budget);
}

const toolIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const toolNamePattern = /^[A-Za-z0-9_-]{1,64}$/;

function userBlock(value: unknown, budget: Budget): void {
  const block = asRecord(value);
  switch (block?.type) {
    case 'text':
      return textBlock(block, budget);
    case 'image':
      return imageBlock(block, budget);
    case 'tool_result': {
      only(block, [
        'type',
        'tool_use_id',
        'content',
        'is_error',
        'cache_control',
      ]);
      if (
        typeof block.tool_use_id !== 'string' ||
        !toolIdPattern.test(block.tool_use_id) ||
        (block.is_error !== undefined && typeof block.is_error !== 'boolean')
      )
        throw invalid();
      const content = block.content;
      if (Array.isArray(content)) {
        if (content.length > 50) throw invalid();
        for (const item of content) {
          const inner = asRecord(item);
          if (inner?.type === 'text') textBlock(inner, budget);
          else if (inner?.type === 'image') imageBlock(inner, budget);
          else throw invalid();
        }
      } else if (content !== undefined) text(content, 400_000);
      return cacheControl(block.cache_control, budget);
    }
    default:
      throw invalid();
  }
}

function assistantBlock(value: unknown, budget: Budget): void {
  const block = asRecord(value);
  switch (block?.type) {
    case 'text':
      return textBlock(block, budget);
    case 'tool_use': {
      only(block, ['type', 'id', 'name', 'input', 'caller', 'cache_control']);
      if (
        typeof block.id !== 'string' ||
        !toolIdPattern.test(block.id) ||
        typeof block.name !== 'string' ||
        !toolNamePattern.test(block.name) ||
        asRecord(block.input) === null
      )
        throw invalid();
      // Replies name the caller of a client tool call as {"type": "direct"}.
      if (block.caller !== undefined) {
        const caller = asRecord(block.caller);
        if (caller?.type !== 'direct') throw invalid();
        only(caller, ['type']);
      }
      return cacheControl(block.cache_control, budget);
    }
    // Replayed thinking from an earlier reply, passed back unchanged.
    case 'thinking':
      only(block, ['type', 'thinking', 'signature']);
      text(block.thinking, 400_000);
      text(block.signature, 100_000);
      return;
    case 'redacted_thinking':
      only(block, ['type', 'data']);
      text(block.data, 400_000);
      return;
    default:
      throw invalid();
  }
}

export interface ValidatedAiRequest {
  readonly model: HostedAiModel;
  readonly maxTokens: number;
}

/**
 * Strict: every field and block type must be one the app's Anthropic adapter sends. Anything
 * else (stream, metadata, thinking, output_config, temperature, stop_sequences, server tools,
 * documents, URL or file images, forced tool choice, 1-hour cache writes) is refused.
 */
export function validateHostedAiRequest(body: unknown): ValidatedAiRequest {
  const root = asRecord(body);
  if (root === null) throw invalid();
  for (const key of Object.keys(root))
    if (!topLevelFields.has(key))
      throw invalid(
        'unsupported_field',
        /^[a-z_]{1,32}$/.test(key)
          ? `The field "${key}" is not accepted.`
          : 'The AI request has a field that is not accepted.',
      );
  if (
    typeof root.model !== 'string' ||
    !(hostedAiModels as readonly string[]).includes(root.model)
  )
    throw invalid(
      'model_not_allowed',
      'Use claude-haiku-5-5 or claude-sonnet-5-5.',
    );
  const maxTokens = root.max_tokens;
  if (
    typeof maxTokens !== 'number' ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens < 1
  )
    throw invalid();
  if (maxTokens > maximumOutputTokens)
    throw invalid(
      'max_tokens_too_large',
      `max_tokens may be at most ${String(maximumOutputTokens)}.`,
    );
  const budget: Budget = { images: 0, imageBytes: 0, cacheMarkers: 0 };
  cacheControl(root.cache_control, budget);

  const system = root.system;
  if (Array.isArray(system)) {
    if (system.length === 0 || system.length > 8) throw invalid();
    for (const item of system) {
      const block = asRecord(item);
      if (block?.type !== 'text') throw invalid();
      textBlock(block, budget);
    }
  } else if (system !== undefined) text(system, 400_000);

  const tools = root.tools;
  if (tools !== undefined) {
    if (!Array.isArray(tools) || tools.length > 64) throw invalid();
    for (const item of tools) {
      const tool = asRecord(item);
      if (tool === null) throw invalid();
      only(tool, [
        'name',
        'description',
        'input_schema',
        'cache_control',
        'strict',
      ]);
      if (tool.description !== undefined) text(tool.description, 20_000);
      const schema = asRecord(tool.input_schema);
      if (
        typeof tool.name !== 'string' ||
        !toolNamePattern.test(tool.name) ||
        schema?.type !== 'object' ||
        JSON.stringify(schema).length > 100_000 ||
        (tool.strict !== undefined && typeof tool.strict !== 'boolean')
      )
        throw invalid();
      cacheControl(tool.cache_control, budget);
    }
  }

  const choice = root.tool_choice;
  if (choice !== undefined) {
    const record = asRecord(choice);
    if (record === null) throw invalid();
    // Forced choice ("any", "tool") is a 400 on these models; the app sends "auto".
    if (record.type === 'auto') {
      only(record, ['type', 'disable_parallel_tool_use']);
      if (
        record.disable_parallel_tool_use !== undefined &&
        typeof record.disable_parallel_tool_use !== 'boolean'
      )
        throw invalid();
    } else if (record.type === 'none') only(record, ['type']);
    else throw invalid();
  }

  const messages = root.messages;
  if (
    !Array.isArray(messages) ||
    messages.length === 0 ||
    messages.length > 500
  )
    throw invalid();
  for (const item of messages) {
    const message = asRecord(item);
    if (message === null) throw invalid();
    only(message, ['role', 'content']);
    const role = message.role;
    if (role !== 'user' && role !== 'assistant') throw invalid();
    const content = message.content;
    if (typeof content === 'string') {
      text(content, 400_000);
      continue;
    }
    if (!Array.isArray(content) || content.length === 0 || content.length > 200)
      throw invalid();
    for (const block of content)
      if (role === 'user') userBlock(block, budget);
      else assistantBlock(block, budget);
  }
  return { model: root.model as HostedAiModel, maxTokens };
}

// ---------------------------------------------------------------------------
// Reply handling

function count(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 10_000_000
    ? value
    : null;
}

/** Token usage from a Messages reply, or null when the reply is not a well-formed message. */
export function replyUsage(raw: string): TokenUsage | null {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  const root = asRecord(body);
  const usage = asRecord(root?.usage);
  if (root?.type !== 'message' || usage === null) return null;
  const input = count(usage.input_tokens);
  const output = count(usage.output_tokens);
  const cacheRead = count(usage.cache_read_input_tokens);
  const cacheWrite = count(usage.cache_creation_input_tokens);
  if (
    input === null ||
    output === null ||
    cacheRead === null ||
    cacheWrite === null
  )
    return null;
  const split = asRecord(usage.cache_creation);
  const write1h = count(split?.ephemeral_1h_input_tokens);
  if (write1h === null || write1h > cacheWrite) return null;
  return {
    input,
    output,
    cacheRead,
    cacheWrite5m: cacheWrite - write1h,
    cacheWrite1h: write1h,
  };
}

function secondsUntil(next: Date, now: Date): number {
  return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
}

function nextUtcDay(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  );
}

function nextUtcMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

function proRequired(): ApiError {
  return new ApiError(
    402,
    'pro_required',
    'permanent_request',
    'Built-in AI is part of Saker Pro.',
  );
}

function refusal(status: ReserveStatus | PrecheckStatus, now: Date): ApiError {
  switch (status) {
    case 'allowance_sonnet_exhausted':
      return new ApiError(
        429,
        'allowance_sonnet_exhausted',
        'rate_limited',
        "This month's allowance for the deeper model is used up. Claude Haiku is still available.",
        { retryAfterSeconds: secondsUntil(nextUtcMonth(now), now) },
      );
    case 'allowance_exhausted':
      return new ApiError(
        429,
        'allowance_exhausted',
        'rate_limited',
        "Today's built-in AI allowance is used up.",
        { retryAfterSeconds: secondsUntil(nextUtcDay(now), now) },
      );
    case 'allowance_request_too_large':
      // Room is left, but not enough for this request's worst case. A Haiku prompt over about
      // 95,000 tokens never fits the $0.05 daily amount, so tomorrow may not help either.
      return new ApiError(
        429,
        'allowance_request_too_large',
        'rate_limited',
        'This request is too large for the built-in AI allowance left today. Start a new chat or send a shorter message.',
        { retryAfterSeconds: secondsUntil(nextUtcDay(now), now) },
      );
    case 'service_paused':
      return new ApiError(
        503,
        'service_budget_reached',
        'retryable_transport',
        'Built-in AI is paused. Your own key and Connect AI still work.',
        { retryAfterSeconds: 900 },
      );
    case 'service_budget_reached':
      return new ApiError(
        503,
        'service_budget_reached',
        'retryable_transport',
        "Built-in AI has reached today's limit. Your own key and Connect AI still work.",
        { retryAfterSeconds: secondsUntil(nextUtcDay(now), now) },
      );
    default:
      return proRequired();
  }
}

function upstreamUnavailable(
  code = 'ai_upstream_unavailable',
  retryAfterSeconds = 30,
  statusCode = 503,
): ApiError {
  return new ApiError(
    statusCode,
    code,
    'retryable_transport',
    'The AI provider is temporarily unavailable.',
    { retryAfterSeconds },
  );
}

/** Node network error codes that mean the request never left this server. */
const notSentCodes: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
]);

function networkCode(error: unknown): string | undefined {
  // The SDK wraps fetch's TypeError, which wraps the socket error.
  let cause: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (cause === null || typeof cause !== 'object') return undefined;
    const record = cause as { code?: unknown; cause?: unknown };
    if (typeof record.code === 'string') return record.code;
    cause = record.cause;
  }
  return undefined;
}

/**
 * Whether Anthropic cleanly refused the call, so nothing was billed and the reservation can
 * be released:
 *   - an HTTP 4xx answer with an Anthropic error body (400, 401, 403, 404, 413, 422, 429);
 *   - an HTTP 529 answer with an "overloaded_error" body: Anthropic declining for capacity,
 *     before any work, so a long overload does not charge every retry at the worst case;
 *   - a connection that was never made (DNS failure or connection refused).
 * Everything else after the request may have been sent is treated as billed and keeps the
 * worst case: a timeout, a dropped connection, a 5xx, an unreadable or unparseable reply, or
 * an unknown error.
 */
export function cleanlyRefused(error: unknown): boolean {
  if (error instanceof Anthropic.APIConnectionError)
    return (
      !(error instanceof Anthropic.APIConnectionTimeoutError) &&
      notSentCodes.has(networkCode(error.cause) ?? '')
    );
  if (
    !(error instanceof Anthropic.APIError) ||
    typeof error.status !== 'number'
  )
    return false;
  const body = asRecord(error.error);
  const inner = asRecord(body?.error);
  if (body?.type !== 'error' || typeof inner?.type !== 'string') return false;
  return (
    (error.status >= 400 && error.status < 500) ||
    (error.status === 529 && inner.type === 'overloaded_error')
  );
}

const ledgerAttempts = 3;

/** Retries a ledger write; settle and release are idempotent by reservation id. */
async function withRetries<T>(attempt: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (tries >= ledgerAttempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * tries * tries));
    }
  }
}

function upstreamStatus(
  error: unknown,
): number | 'timeout' | 'connection' | 'other' {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (error instanceof Anthropic.APIConnectionError) return 'connection';
  if (error instanceof Anthropic.APIError && typeof error.status === 'number')
    return error.status;
  return 'other';
}

/** Maps an SDK error to the route's error; upstream messages are never forwarded. */
/**
 * Whether Anthropic refused because a spend limit was reached
 * (https://platform.claude.com/docs/en/api/rate-limits, "Spend limits"): the tier cap is a
 * 429 with error.details.error_code "enforced_spend_limit_reached"; a limit the owner set in
 * the Console is a 400 whose message starts "You have reached your specified". Neither has
 * its own error type, so these documented markers are the only way to tell them apart.
 */
export function isSpendLimitError(error: unknown): boolean {
  if (!(error instanceof Anthropic.APIError)) return false;
  const inner = asRecord(asRecord(error.error)?.error);
  const details = asRecord(inner?.details);
  return (
    (error.status === 429 &&
      details?.error_code === 'enforced_spend_limit_reached') ||
    (error.status === 400 &&
      typeof inner?.message === 'string' &&
      inner.message.startsWith('You have reached your specified'))
  );
}

function mapUpstreamError(error: unknown, now: Date): ApiError {
  if (isSpendLimitError(error)) return refusal('service_budget_reached', now);
  const status = upstreamStatus(error);
  if (status === 'timeout')
    return upstreamUnavailable('ai_upstream_timeout', 30, 504);
  if (status === 'connection' || status === 'other')
    return upstreamUnavailable();
  if (status === 429) {
    const header =
      error instanceof Anthropic.APIError
        ? Number((error.headers as Headers | undefined)?.get('retry-after'))
        : NaN;
    return upstreamUnavailable(
      'ai_upstream_busy',
      Number.isFinite(header) && header >= 1
        ? Math.min(300, Math.ceil(header))
        : 30,
    );
  }
  if (status === 400 || status === 413 || status === 422)
    return invalid(
      'ai_request_rejected',
      'The AI provider could not accept this request.',
    );
  return upstreamUnavailable();
}

// ---------------------------------------------------------------------------
// Routes

export interface HostedAiRuntime {
  readonly store: HostedAiStore;
  readonly upstream: HostedAiUpstream;
  readonly dailyBudgetMicroUsd: number;
  readonly now?: () => Date;
  /** True on a self-hosted server with its operator's key: no Saker Pro check. */
  readonly everyoneEntitled?: boolean;
  /** True when the operator runs their own model: requests cost nothing. */
  readonly localModel?: boolean;
  /** How long one GET of a running answer waits; replyWaitMilliseconds unless a test says. */
  readonly replyWaitMilliseconds?: number;
}

export function createHostedAiRuntime(
  settings: HostedAiSettings,
  store: HostedAiStore,
  fetch: HostedAiFetch,
): HostedAiRuntime {
  if (settings.enabled && settings.local !== undefined)
    return {
      store,
      upstream: createLocalUpstream(settings.local, fetch),
      // Nothing is ever charged against it; it only has to be more than zero.
      dailyBudgetMicroUsd: 1,
      everyoneEntitled: true,
      localModel: true,
    };
  if (
    !settings.enabled ||
    settings.anthropicApiKey === undefined ||
    settings.dailyBudgetMicroUsd === undefined
  )
    throw new Error('Hosted AI is not enabled.');
  return {
    store,
    upstream: createAnthropicUpstream(settings.anthropicApiKey, fetch),
    dailyBudgetMicroUsd: settings.dailyBudgetMicroUsd,
    ...(settings.operatorKey === true ? { everyoneEntitled: true } : {}),
  };
}

function setAllowanceHeaders(reply: FastifyReply, state: AllowanceState): void {
  void reply.header(allowanceHeader, String(state.percentUsed));
  void reply.header(allowanceTierHeader, state.tier);
}

/** CORS for the Saker website only; the session travels in the bearer header, never a cookie. */
function corsOnSend(
  request: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
  done: (error: Error | null, payload?: unknown) => void,
): void {
  const origin = request.headers.origin;
  if (typeof origin === 'string' && hostedAiCorsOrigins.has(origin)) {
    void reply.header('access-control-allow-origin', origin);
    void reply.header(
      'access-control-expose-headers',
      `retry-after, ${allowanceHeader}, ${allowanceTierHeader}`,
    );
  }
  void reply.header('vary', 'origin');
  done(null, payload);
}

function requireJson(
  request: FastifyRequest,
  _reply: FastifyReply,
  done: HookHandlerDoneFunction,
): void {
  const type = request.headers['content-type'];
  if (typeof type !== 'string' || !/^application\/json(?:\s*;|$)/i.test(type)) {
    done(
      new ApiError(
        415,
        'unsupported_media_type',
        'permanent_request',
        'Content-Type must be application/json.',
      ),
    );
    return;
  }
  done();
}

/** The built-in AI for Saker Pro bought from a self-hosted account (no Saker Cloud session). */
export const selfHostAiMessagesPath = '/v1/ai/selfhost/messages';
export const selfHostAiAllowancePath = '/v1/ai/selfhost/allowance';
export const selfHostAiRepliesPath = '/v1/ai/selfhost/replies';

interface HostedAiRouteSet {
  readonly gate: AiRequestGate;
  readonly replies: AiReplies;
  readonly messagesPath: string;
  readonly allowancePath: string;
  readonly repliesPath: string;
  /** The account the request is for; throws when there is none. */
  readonly auth: (request: FastifyRequest) => Promise<string>;
  /** Saker Cloud sessions: checked by the app-wide gate and rate-limited by account. */
  readonly sessions: boolean;
}

export function registerHostedAiRoutes(
  app: FastifyInstance,
  options: {
    readonly authVerifier: AuthVerifier;
    readonly hostedAi: HostedAiRuntime;
    readonly billing?: BillingRuntime;
  },
): void {
  const gate = new AiRequestGate();
  const replies = new AiReplies();
  registerHostedAiRouteSet(app, options, {
    gate,
    replies,
    messagesPath: hostedAiMessagesPath,
    allowancePath: hostedAiAllowancePath,
    repliesPath: hostedAiRepliesPath,
    sessions: true,
    auth: async (request) => {
      const principal = await authenticateRequest(
        request,
        options.authVerifier,
      );
      // First-party sessions only: website delegation and external OAuth tokens are refused.
      requireFirstParty(principal);
      return principal.subject;
    },
  });
  // Saker Pro bought from a self-hosted account: the caller is its RevenueCat customer id
  // (`Bearer sh_<32 hex>`), which names a stand-in account once RevenueCat reported the
  // purchase. Only on Saker Cloud, which sells Pro (never with an operator's own key).
  const billing = options.billing;
  if (
    billing !== undefined &&
    options.hostedAi.everyoneEntitled !== true &&
    billing.store.resolveCustomer !== undefined
  ) {
    const resolve = billing.store.resolveCustomer.bind(billing.store);
    const lookups = new CallerLookups();
    registerHostedAiRouteSet(app, options, {
      gate,
      replies,
      messagesPath: selfHostAiMessagesPath,
      allowancePath: selfHostAiAllowancePath,
      repliesPath: selfHostAiRepliesPath,
      sessions: false,
      auth: async (request) => {
        const id = selfHostCustomerFromAuthorization(
          request.headers.authorization,
        );
        if (id === null) throw authenticationRequired('invalid_token');
        const user = await lookups.find(id, () => resolve(id));
        if (user === null) throw proRequired();
        return user;
      },
    });
  }
}

function registerHostedAiRouteSet(
  app: FastifyInstance,
  options: {
    readonly authVerifier: AuthVerifier;
    readonly hostedAi: HostedAiRuntime;
    readonly billing?: BillingRuntime;
  },
  set: HostedAiRouteSet,
): void {
  const runtime = options.hostedAi;
  const now = runtime.now ?? (() => new Date());
  const auth = set.auth;
  const routeConfig = (max: number, onRequest: boolean) =>
    set.sessions
      ? {
          sakerAuthenticated: true,
          rateLimit: {
            max,
            timeWindow: '1 minute',
            ...(onRequest ? { hook: 'onRequest' as const } : {}),
          },
        }
      : {
          rateLimit: {
            max,
            timeWindow: '1 minute',
            keyGenerator: selfHostRateKey,
            hook: 'onRequest' as const,
          },
        };

  for (const [path, method] of (set.sessions
    ? [
        [set.messagesPath, 'POST'],
        [set.allowancePath, 'GET'],
      ]
    : []) as [string, string][]) {
    // B7-06: no rate limit on preflights. They do no work (no auth, database or upstream
    // call), and with forwarded addresses untrusted every anonymous caller would share one
    // per-address bucket, so one outsider could block built-in AI on the website for all.
    app.options(path, (request, reply) => {
      const origin = request.headers.origin;
      if (typeof origin !== 'string' || !hostedAiCorsOrigins.has(origin))
        throw new ApiError(
          403,
          'cors_origin_refused',
          'permanent_request',
          'This origin may not call the built-in AI.',
        );
      return reply
        .status(204)
        .header('access-control-allow-origin', origin)
        .header('access-control-allow-methods', method)
        .header(
          'access-control-allow-headers',
          `authorization, content-type, ${requestIdHeader}`,
        )
        .header('access-control-max-age', '600')
        .header('vary', 'origin')
        .send();
    });
  }

  app.get(
    set.allowancePath,
    {
      config: routeConfig(60, false),
      onSend: corsOnSend,
    },
    async (request, reply) => {
      const userId = await auth(request);
      const state = await runtime.store.allowance(userId);
      setAllowanceHeaders(reply, state);
      return { tier: state.tier, percent_used: state.percentUsed };
    },
  );

  const deliver = (reply: FastifyReply, outcome: AiOutcome): FastifyReply => {
    if (outcome.state !== undefined) setAllowanceHeaders(reply, outcome.state);
    if (outcome.raw === undefined) throw outcome.error;
    return reply
      .type('application/json; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(outcome.raw);
  };

  // Only the account that sent the message finds it. Costs nothing: no Anthropic call.
  app.get<{ Params: { id: string } }>(
    `${set.repliesPath}/:id`,
    { config: routeConfig(60, false) },
    async (request, reply) => {
      const userId = await auth(request);
      const running = set.replies.find(userId, request.params.id.toLowerCase());
      if (running === undefined)
        throw new ApiError(
          404,
          'ai_reply_not_found',
          'permanent_request',
          'There is no answer for that request.',
        );
      let timer: NodeJS.Timeout | undefined;
      const outcome = await Promise.race([
        running,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => {
            resolve(undefined);
          }, runtime.replyWaitMilliseconds ?? replyWaitMilliseconds);
        }),
      ]);
      clearTimeout(timer);
      if (outcome === undefined)
        return reply.status(202).send({ status: 'running' });
      request.log.info(
        { code: 'hosted_ai_reply_collected' },
        'Hosted AI answer collected after a lost connection',
      );
      return deliver(reply, outcome);
    },
  );

  const places = new WeakMap<FastifyRequest, AiPlace>();

  // B7-05: everything that can refuse a request without its body runs before the body
  // (up to maximumAiRequestBytes) is read and parsed. Order: the signature check
  // (app-level onRequest), then this route's per-account rate limit (route-level
  // onRequest, so it runs after authentication and is keyed by the verified account),
  // then, in preParsing, first-party, header, content-type and Saker Pro checks,
  // and last the limit on bodies held in memory.
  const refuseBeforeBody = async (
    request: FastifyRequest,
    reply: FastifyReply,
    payload: unknown,
  ): Promise<unknown> => {
    const userId = await auth(request);
    // The server talks to Anthropic with its own headers; no client header is passed on.
    for (const name of ['anthropic-beta', 'anthropic-version', 'x-api-key'])
      if (request.headers[name] !== undefined)
        throw invalid(
          'unsupported_header',
          `The header "${name}" is not accepted.`,
        );
    const type = request.headers['content-type'];
    if (typeof type !== 'string' || !/^application\/json(?:\s*;|$)/i.test(type))
      throw new ApiError(
        415,
        'unsupported_media_type',
        'permanent_request',
        'Content-Type must be application/json.',
      );
    const admitted = async (): Promise<unknown> => {
      const declared = Number(request.headers['content-length']);
      const leave = await set.gate.enter(
        userId,
        // Without a declared length the body may be as large as the limit allows.
        Number.isSafeInteger(declared) && declared >= 0
          ? Math.min(declared, maximumAiRequestBytes)
          : maximumAiRequestBytes,
      );
      if (reply.raw.destroyed) {
        leave();
        return payload;
      }
      const place: AiPlace = { leave, working: false, closed: false };
      places.set(request, place);
      // Closes after the answer is sent, and also when the caller hangs up. A message being
      // worked on goes on and still holds its body, so it keeps its place until it is done.
      reply.raw.once('close', () => {
        place.closed = true;
        if (!place.working) leave();
      });
      return payload;
    };
    // A self-hosted server with its operator's key has no Saker Pro: everyone may use it.
    if (runtime.everyoneEntitled === true) return admitted();
    const isPro = options.billing?.isPro;
    if (isPro === undefined)
      throw new ApiError(
        503,
        'pro_check_unavailable',
        'retryable_transport',
        'Saker Pro status is temporarily unavailable.',
      );
    // Storage failures throw 503 billing_store_unavailable and pass through unchanged.
    if (!(await isPro(userId))) throw proRequired();
    return admitted();
  };

  app.post(
    set.messagesPath,
    {
      bodyLimit: maximumAiRequestBytes,
      config: routeConfig(30, true),
      preParsing: refuseBeforeBody,
      preValidation: requireJson,
      onSend: corsOnSend,
    },
    async (request, reply) => {
      const started = performance.now();
      // Authenticated, first-party and Pro-checked in preParsing; repeated here
      // (cached per request) so the handler never runs without a principal.
      const userId = await auth(request);

      const { model, maxTokens } = validateHostedAiRequest(request.body);
      const body = request.body as Record<string, unknown>;
      const requestId = request.headers[requestIdHeader];
      if (
        requestId !== undefined &&
        (typeof requestId !== 'string' || !uuidPattern.test(requestId))
      )
        throw invalid('invalid_request_id', 'The request id must be a UUID.');
      const log = (fields: Record<string, unknown>): void => {
        request.log.info(
          {
            code: 'hosted_ai',
            model,
            latency_ms: Math.round(performance.now() - started),
            ...fields,
          },
          'Hosted AI request',
        );
      };

      // Runs to the end whether or not the caller is still connected.
      const place = places.get(request);
      const run = async (): Promise<AiOutcome> => {
        if (place !== undefined) place.working = true;
        let state: AllowanceState | undefined;
        try {
          // Cheap refusals first, so a paused service or a used-up account spends no count call.
          const early = await runtime.store.precheck(
            userId,
            model,
            runtime.dailyBudgetMicroUsd,
          );
          if (early.status !== 'ok') {
            state = early;
            log({ outcome: early.status });
            throw refusal(early.status, now());
          }

          let promptTokens: number;
          try {
            promptTokens = await runtime.upstream.countTokens(body);
          } catch (error) {
            log({
              outcome: 'count_failed',
              upstream_status: upstreamStatus(error),
            });
            throw mapUpstreamError(error, now());
          }
          if (!Number.isSafeInteger(promptTokens) || promptTokens < 0)
            throw upstreamUnavailable();
          if (promptTokens > maximumPromptTokens) {
            log({ outcome: 'prompt_too_large', prompt_tokens: promptTokens });
            throw invalid(
              'prompt_too_large',
              `The conversation is too long (more than ${String(maximumPromptTokens)} tokens). Start a new chat.`,
            );
          }

          const worst =
            runtime.localModel === true
              ? 0
              : worstCaseMicroUsd(model, promptTokens, maxTokens);
          const reservation = await runtime.store.reserve(
            userId,
            model,
            worst,
            runtime.dailyBudgetMicroUsd,
          );
          state = reservation;
          if (
            reservation.status !== 'reserved' ||
            reservation.reservationId === undefined
          ) {
            log({ outcome: reservation.status, prompt_tokens: promptTokens });
            throw refusal(reservation.status, now());
          }
          const reservationId = reservation.reservationId;

          let raw: string;
          try {
            raw = await runtime.upstream.createMessage(body);
          } catch (error) {
            const refused = cleanlyRefused(error);
            try {
              // Anything but a clean refusal may have been billed: keep the worst case, which is
              // never reduced later. If every write fails, the reservation is charged at its worst
              // case when it expires.
              if (refused)
                await withRetries(() =>
                  runtime.store.release(reservationId, userId),
                );
              else
                await withRetries(() =>
                  runtime.store.settle(reservationId, userId, model, {
                    inputTokens: 0,
                    outputTokens: 0,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 0,
                    costMicroUsd: worst,
                  }),
                );
            } catch {
              log({ outcome: 'ledger_update_failed' });
            }
            log({
              outcome: isSpendLimitError(error)
                ? 'anthropic_spend_limit'
                : refused
                  ? 'upstream_refused'
                  : 'upstream_failed_charged',
              upstream_status: upstreamStatus(error),
            });
            throw mapUpstreamError(error, now());
          }

          const usage = replyUsage(raw);
          const cost =
            usage === null || runtime.localModel === true
              ? worst
              : feeMicroUsd(model, usage);
          try {
            state = await withRetries(() =>
              runtime.store.settle(reservationId, userId, model, {
                inputTokens: usage?.input ?? 0,
                outputTokens: usage?.output ?? 0,
                cacheReadTokens: usage?.cacheRead ?? 0,
                cacheWriteTokens:
                  (usage?.cacheWrite5m ?? 0) + (usage?.cacheWrite1h ?? 0),
                costMicroUsd: cost,
              }),
            );
          } catch {
            // The reply was paid for; return it. The reservation keeps counting and is charged at
            // its worst case when it expires, so the spend is never lost.
            log({ outcome: 'ledger_update_failed' });
          }
          if (usage === null) {
            log({ outcome: 'upstream_invalid_reply' });
            throw upstreamUnavailable('ai_upstream_invalid_reply', 30, 502);
          }
          log({
            outcome: 'ok',
            prompt_tokens: promptTokens,
            input_tokens: usage.input,
            output_tokens: usage.output,
            cache_read_tokens: usage.cacheRead,
            cache_write_tokens: usage.cacheWrite5m + usage.cacheWrite1h,
            cost_micro_usd: cost,
          });
          return { state, raw };
        } catch (error) {
          return { ...(state === undefined ? {} : { state }), error };
        } finally {
          if (place !== undefined) {
            place.working = false;
            if (place.closed) place.leave();
          }
        }
      };
      return deliver(
        reply,
        requestId === undefined
          ? await run()
          : await set.replies.start(userId, requestId.toLowerCase(), run),
      );
    },
  );
}
