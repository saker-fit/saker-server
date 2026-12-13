import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { rejectDuplicateKeys } from './publication-review.js';
import type {
  PublicationModerationStore,
  PublicationVersionedModerationStore,
  PublicationReportStatus,
  PublicationTriageAction,
  PublicationTargetModerationAction,
} from './publication-moderation-store.js';
import { requireFirstParty } from './permissions.js';
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const operation =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const reasons = new Set([
  'spam',
  'harassment',
  'hate',
  'nudity',
  'violence',
  'self_harm',
  'misinformation',
  'impersonation',
  'other',
]);
const badRequest = (): never => {
  throw new ApiError(
    400,
    'invalid_operator_request',
    'permanent_request',
    'Invalid operator request.',
  );
};
const badResponse = (): never => {
  throw new ApiError(
    502,
    'invalid_operator_response',
    'unexpected',
    'Invalid operator response.',
  );
};
type Failure = () => never;
function object(
  value: unknown,
  keys: readonly string[],
  fail: Failure = badResponse,
  required: readonly string[] = keys,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return fail();
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).some((k) => !keys.includes(k)) ||
    required.some((k) => !Object.hasOwn(v, k))
  )
    return fail();
  return Object.fromEntries(
    keys.filter((key) => Object.hasOwn(v, key)).map((key) => [key, v[key]]),
  );
}
const id = (v: unknown): v is string => typeof v === 'string' && uuid.test(v);
const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const status = (v: unknown): v is PublicationReportStatus =>
  v === 'open' || v === 'under_review' || v === 'resolved';
const action = (v: unknown): v is PublicationTriageAction =>
  v === 'mark_under_review' || v === 'dismiss' || v === 'no_action';
function timestamp(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString() === v
  );
}
function text(v: unknown, max: number, bytes: number): v is string {
  if (typeof v !== 'string' || Buffer.byteLength(v, 'utf8') > bytes)
    return false;
  let count = 0;
  for (const c of v) {
    const n = c.codePointAt(0) ?? 0;
    if (++count > max || (n >= 0xd800 && n <= 0xdfff)) return false;
  }
  return true;
}
function note(v: unknown): v is string | null {
  if (v === null) return true;
  if (
    !text(v, 1000, 4000) ||
    v.length === 0 ||
    v !== v.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
  )
    return false;
  for (const c of v) {
    const n = c.codePointAt(0) ?? 0;
    if (
      (n < 32 && n !== 9 && n !== 10 && n !== 13) ||
      (n >= 127 && n <= 159) ||
      (n >= 0x202a && n <= 0x202e) ||
      (n >= 0x2066 && n <= 0x2069)
    )
      return false;
  }
  return true;
}
function json(request: FastifyRequest): unknown {
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
      request.headers['content-type'] ?? '',
    ) ||
    !Buffer.isBuffer(request.body) ||
    request.body.length === 0 ||
    request.body.length > 6144 ||
    request.body.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
  )
    return badRequest();
  try {
    const value = new TextDecoder('utf8', { fatal: true }).decode(request.body);
    rejectDuplicateKeys(value);
    return JSON.parse(value) as unknown;
  } catch {
    return badRequest();
  }
}
const summaryKeys = [
  'report_id',
  'post_id',
  'comment_id',
  'reason',
  'status',
  'revision',
  'resolution',
  'created_at',
  'updated_at',
] as const;
function summary(v: Record<string, unknown>): void {
  if (
    !id(v.report_id) ||
    !id(v.post_id) ||
    v.report_id === v.post_id ||
    !(
      v.comment_id === null ||
      (id(v.comment_id) &&
        v.comment_id !== v.post_id &&
        v.comment_id !== v.report_id)
    ) ||
    typeof v.reason !== 'string' ||
    !reasons.has(v.reason) ||
    !status(v.status) ||
    !integer(v.revision, 1, 1000000) ||
    !(
      v.resolution === null ||
      (v.status === 'resolved' &&
        (v.resolution === 'dismissed' || v.resolution === 'no_action'))
    ) ||
    !timestamp(v.created_at) ||
    !timestamp(v.updated_at) ||
    v.updated_at < v.created_at
  )
    badResponse();
}
function evidence(
  raw: unknown,
  post: string,
  comment: string | null,
  readVersion: 1 | 2,
): Record<string, unknown> {
  const version =
    raw !== null && typeof raw === 'object'
      ? (raw as Record<string, unknown>).evidence_version
      : undefined;
  if (version !== 1 && (readVersion !== 2 || version !== 2)) badResponse();
  const v = object(
    raw,
    comment === null
      ? [
          'evidence_version',
          'kind',
          'post_id',
          'actor_id',
          'publication_revision',
          'projection_kind',
          'caption_excerpt',
          'media',
          'visible_sha256',
        ]
      : [
          'evidence_version',
          'kind',
          'post_id',
          'comment_id',
          'actor_id',
          'parent_comment_id',
          'comment_read_version',
          ...(version === 2 ? ['publication_revision'] : []),
          'comment_state',
          'body_excerpt',
          'visible_sha256',
        ],
  );
  if (
    v.evidence_version !== version ||
    v.post_id !== post ||
    !id(v.actor_id) ||
    v.actor_id === post ||
    typeof v.visible_sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.visible_sha256) ||
    Buffer.byteLength(JSON.stringify(v), 'utf8') > 16384
  )
    badResponse();
  if (comment === null) {
    if (
      v.kind !== 'post' ||
      !integer(v.publication_revision, 1, 2147483647) ||
      !['workout_summary', 'routine_template', 'activity_summary'].includes(
        v.projection_kind as string,
      ) ||
      !text(v.caption_excerpt, 280, 1120) ||
      !Array.isArray(v.media) ||
      v.media.length > 10
    )
      badResponse();
    const media: Record<string, unknown>[] = [];
    const assets = new Set<string>();
    let priorSlot = -1;
    for (const rawAsset of v.media as unknown[]) {
      const asset = object(rawAsset, [
        'asset_id',
        'slot',
        'mime_type',
        'width',
        'height',
        'byte_length',
        'sha256',
      ]);
      if (
        !id(asset.asset_id) ||
        assets.has(asset.asset_id) ||
        !integer(asset.slot, 0, 9) ||
        asset.slot <= priorSlot ||
        asset.mime_type !== 'image/png' ||
        !integer(asset.width, 1, 1200) ||
        !integer(asset.height, 1, 1200) ||
        !integer(asset.byte_length, 1, 8388608) ||
        typeof asset.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(asset.sha256)
      )
        badResponse();
      priorSlot = asset.slot as number;
      assets.add(asset.asset_id as string);
      media.push(asset);
    }
    v.media = media;
  } else if (
    v.kind !== 'comment' ||
    v.comment_id !== comment ||
    v.actor_id === comment ||
    !(
      v.parent_comment_id === null ||
      (id(v.parent_comment_id) &&
        v.parent_comment_id !== comment &&
        v.parent_comment_id !== post)
    ) ||
    v.comment_read_version !== version ||
    (version === 2 && !integer(v.publication_revision, 1, 2147483647)) ||
    v.comment_state !== 'visible' ||
    !text(v.body_excerpt, 280, 1120) ||
    v.body_excerpt.length === 0
  )
    badResponse();
  if (Buffer.byteLength(JSON.stringify(v), 'utf8') > 16384) badResponse();
  return v;
}
function detail(
  raw: unknown,
  report: string,
  readVersion: 1 | 2 = 1,
): Record<string, unknown> {
  const v = object(raw, [
    ...summaryKeys,
    'operator_version',
    'reporter_note',
    'evidence',
    'reviewer_note',
  ]);
  summary(v);
  if (
    v.operator_version !== 1 ||
    v.report_id !== report ||
    !note(v.reporter_note) ||
    !note(v.reviewer_note) ||
    Buffer.byteLength(JSON.stringify(v), 'utf8') > 32768
  )
    badResponse();
  const checked = {
    ...v,
    evidence: evidence(
      v.evidence,
      v.post_id as string,
      v.comment_id as string | null,
      readVersion,
    ),
  };
  if (Buffer.byteLength(JSON.stringify(checked), 'utf8') > 32768) badResponse();
  return checked;
}
function queue(
  raw: unknown,
  wanted: PublicationReportStatus,
  limit: number,
  beforeTime: string | null,
  beforeId: string | null,
): Record<string, unknown> {
  const v = object(raw, ['operator_version', 'status', 'items', 'next_before']);
  if (
    v.operator_version !== 1 ||
    v.status !== wanted ||
    !Array.isArray(v.items) ||
    v.items.length > limit ||
    Buffer.byteLength(JSON.stringify(v), 'utf8') > 65536
  )
    badResponse();
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let priorTime = beforeTime,
    priorId = beforeId,
    last: Record<string, unknown> | undefined;
  for (const item of v.items as unknown[]) {
    const row = object(item, summaryKeys);
    summary(row);
    const time = row.created_at as string,
      identity = row.report_id as string;
    if (
      row.status !== wanted ||
      seen.has(identity) ||
      (priorTime !== null &&
        priorId !== null &&
        (time > priorTime || (time === priorTime && identity >= priorId)))
    )
      badResponse();
    seen.add(identity);
    priorTime = time;
    priorId = identity;
    last = row;
    rows.push(row);
  }
  let next: Record<string, unknown> | null = null;
  if (v.next_before !== null) {
    const cursor = object(v.next_before, ['created_at', 'report_id']);
    if (
      !last ||
      (v.items as unknown[]).length !== limit ||
      cursor.created_at !== last.created_at ||
      cursor.report_id !== last.report_id
    )
      badResponse();
    next = cursor;
  }
  const result = { ...v, items: rows, next_before: next };
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 65536) badResponse();
  return result;
}
function receipt(
  raw: unknown,
  report: string,
  request: string,
  revision: number,
  chosen: PublicationTriageAction,
): Record<string, unknown> {
  const v = object(raw, [
    'operator_version',
    'request_id',
    'report_id',
    'revision',
    'status',
    'resolution',
    'action',
    'reviewed_at',
  ]);
  const expectedStatus =
      chosen === 'mark_under_review' ? 'under_review' : 'resolved',
    resolution =
      chosen === 'dismiss'
        ? 'dismissed'
        : chosen === 'no_action'
          ? 'no_action'
          : null;
  if (
    v.operator_version !== 1 ||
    v.request_id !== request ||
    v.report_id !== report ||
    v.revision !== revision + 1 ||
    v.status !== expectedStatus ||
    v.resolution !== resolution ||
    v.action !== chosen ||
    !timestamp(v.reviewed_at)
  )
    badResponse();
  return v;
}
function moderationTarget(
  v: Record<string, unknown>,
  report: string,
  version: 1 | 2,
): void {
  if (
    v.moderation_version !== version ||
    (version === 2 && !integer(v.publication_revision, 1, 2147483647)) ||
    v.report_id !== report ||
    !id(v.post_id) ||
    v.post_id === report ||
    !(
      v.comment_id === null ||
      (id(v.comment_id) &&
        v.comment_id !== v.post_id &&
        v.comment_id !== report)
    ) ||
    !integer(v.report_revision, 1, 1000000) ||
    !integer(v.revision, 1, 1000000) ||
    !(v.state === 'visible' || v.state === 'hidden')
  )
    badResponse();
}
function moderationStatus(
  raw: unknown,
  report: string,
  version: 1 | 2 = 1,
): Record<string, unknown> {
  const v = object(raw, [
    'moderation_version',
    ...(version === 2 ? ['publication_revision'] : []),
    'report_id',
    'report_revision',
    'post_id',
    'comment_id',
    'revision',
    'state',
    'can_hide',
    'can_restore',
  ]);
  moderationTarget(v, report, version);
  if (
    typeof v.can_hide !== 'boolean' ||
    typeof v.can_restore !== 'boolean' ||
    (v.can_hide && (v.state !== 'visible' || v.can_restore)) ||
    (v.can_restore && v.state !== 'hidden')
  )
    badResponse();
  return v;
}
function moderationReceipt(
  raw: unknown,
  report: string,
  request: string,
  reportRevision: number,
  revision: number,
  chosen: PublicationTargetModerationAction,
  contentRevision?: number,
): Record<string, unknown> {
  const version = contentRevision === undefined ? 1 : 2;
  const v = object(raw, [
    'moderation_version',
    ...(version === 2 ? ['publication_revision'] : []),
    'request_id',
    'report_id',
    'report_revision',
    'post_id',
    'comment_id',
    'revision',
    'state',
    'action',
    'moderated_at',
  ]);
  moderationTarget(v, report, version);
  if (
    (version === 2 && v.publication_revision !== contentRevision) ||
    v.request_id !== request ||
    v.report_revision !== reportRevision ||
    v.revision !== revision + 1 ||
    v.action !== chosen ||
    v.state !== (chosen === 'hide' ? 'hidden' : 'visible') ||
    !timestamp(v.moderated_at)
  )
    badResponse();
  return v;
}
function emptyRead(request: FastifyRequest): void {
  if (
    request.body !== undefined ||
    request.headers['transfer-encoding'] !== undefined ||
    (request.headers['content-length'] !== undefined &&
      request.headers['content-length'] !== '0')
  )
    badRequest();
}
/** Separately optional, dark by default; ordinary publication composition never
 * installs this control plane. Database capabilities are the authorization seam. */
export function registerPublicationModerationRoutes(
  app: FastifyInstance,
  store: PublicationModerationStore,
  verifier: AuthVerifier,
): void {
  app.register((scope, _options, done) => {
    const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_request, body, finish) => finish(null, body),
    );
    scope.addHook('onRequest', async (request, reply) => {
      void reply.header('cache-control', 'no-store');
      const p = await verifier.verifyBearerToken(
        bearerTokenFromAuthorization(request.headers.authorization),
      );
      // Delegated or externally scoped tokens never act as the owner here.
      requireFirstParty(p);
      if (!id(p.subject) || !id(p.sessionId))
        throw authenticationRequired('invalid_subject');
      principals.set(request, p);
    });
    const principal = (request: FastifyRequest): AuthenticatedPrincipal => {
      const p = principals.get(request);
      if (p === undefined) throw authenticationRequired();
      return p;
    };
    const current = (): PublicationVersionedModerationStore => {
      const value = store.versioned;
      if (value === undefined) return badRequest();
      return value;
    };
    const readVersion = (request: FastifyRequest): 1 | 2 => {
      const query = object(request.query, ['read_version'], badRequest, []);
      if (query.read_version === undefined) return 1;
      if (query.read_version !== '2' || store.versioned === undefined)
        badRequest();
      return 2;
    };
    scope.get(
      '/api/v1/operator/publication-reports',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request) => {
        const p = principal(request);
        emptyRead(request);
        const q = object(
            request.query,
            ['status', 'limit', 'before_time', 'before_id'],
            badRequest,
            [],
          ),
          state = q.status ?? 'open',
          rawLimit = q.limit ?? '20';
        if (
          !status(state) ||
          typeof rawLimit !== 'string' ||
          !/^[1-9][0-9]?$/.test(rawLimit) ||
          !integer(Number(rawLimit), 1, 50)
        )
          badRequest();
        const time = q.before_time ?? null,
          identity = q.before_id ?? null;
        if (
          (time === null) !== (identity === null) ||
          (time !== null && (!timestamp(time) || !id(identity)))
        )
          badRequest();
        const input = {
          status: state as PublicationReportStatus,
          limit: Number(rawLimit),
          beforeTime: time as string | null,
          beforeId: identity as string | null,
        };
        return queue(
          await store.listPublicationReports(p, input),
          input.status,
          input.limit,
          input.beforeTime,
          input.beforeId,
        );
      },
    );
    scope.get<{ Params: { reportId: string } }>(
      '/api/v1/operator/publication-reports/:reportId',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request) => {
        const p = principal(request);
        emptyRead(request);
        const report = request.params.reportId;
        const version = readVersion(request);
        if (!id(report)) badRequest();
        return detail(
          await (version === 2
            ? current().readPublicationReportV2(p, report)
            : store.readPublicationReport(p, report)),
          report,
          version,
        );
      },
    );
    scope.post<{ Params: { reportId: string } }>(
      '/api/v1/operator/publication-reports/:reportId/actions',
      {
        bodyLimit: 6144,
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      },
      async (request) => {
        const p = principal(request),
          report = request.params.reportId;
        if (!id(report) || Object.keys(request.query as object).length !== 0)
          badRequest();
        const input = object(
          json(request),
          ['request_id', 'expected_revision', 'action', 'note'],
          badRequest,
        );
        if (
          typeof input.request_id !== 'string' ||
          !operation.test(input.request_id) ||
          !integer(input.expected_revision, 1, 999999) ||
          !action(input.action) ||
          !note(input.note)
        )
          badRequest();
        const checked = {
          requestId: input.request_id as string,
          expectedRevision: input.expected_revision as number,
          action: input.action as PublicationTriageAction,
          note: input.note as string | null,
        };
        return receipt(
          await store.triagePublicationReport(p, report, checked),
          report,
          checked.requestId,
          checked.expectedRevision,
          checked.action,
        );
      },
    );
    const targets = store.targets;
    if (targets !== undefined) {
      scope.get<{ Params: { reportId: string } }>(
        '/api/v1/operator/publication-reports/:reportId/moderation',
        { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
        async (request) => {
          const p = principal(request);
          emptyRead(request);
          const report = request.params.reportId;
          const version = readVersion(request);
          if (!id(report)) badRequest();
          return moderationStatus(
            await (version === 2
              ? current().readPublicationModerationV2(p, report)
              : targets.readPublicationModeration(p, report)),
            report,
            version,
          );
        },
      );
      scope.post<{ Params: { reportId: string } }>(
        '/api/v1/operator/publication-reports/:reportId/moderation',
        {
          bodyLimit: 6144,
          config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        },
        async (request) => {
          const p = principal(request),
            report = request.params.reportId;
          if (!id(report) || Object.keys(request.query as object).length !== 0)
            badRequest();
          const raw = json(request);
          if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
            badRequest();
          const candidate = raw as Record<string, unknown>,
            v2 =
              Object.hasOwn(candidate, 'write_version') ||
              Object.hasOwn(candidate, 'expected_content_revision');
          if (
            v2 &&
            (candidate.write_version !== 2 ||
              !integer(candidate.expected_content_revision, 1, 2147483647) ||
              store.versioned === undefined)
          )
            badRequest();
          const input = object(
            raw,
            [
              ...(v2 ? ['write_version', 'expected_content_revision'] : []),
              'request_id',
              'expected_report_revision',
              'expected_revision',
              'action',
              'note',
            ],
            badRequest,
          );
          if (
            typeof input.request_id !== 'string' ||
            !operation.test(input.request_id) ||
            !integer(input.expected_report_revision, 1, 1000000) ||
            !integer(input.expected_revision, 1, 999999) ||
            !(input.action === 'hide' || input.action === 'restore') ||
            !note(input.note)
          )
            badRequest();
          const checked = {
            requestId: input.request_id as string,
            expectedReportRevision: input.expected_report_revision as number,
            expectedRevision: input.expected_revision as number,
            action: input.action as PublicationTargetModerationAction,
            note: input.note as string | null,
          };
          return moderationReceipt(
            await (v2
              ? current().moderatePublicationTargetV2(p, report, {
                  ...checked,
                  expectedContentRevision:
                    input.expected_content_revision as number,
                })
              : targets.moderatePublicationTarget(p, report, checked)),
            report,
            checked.requestId,
            checked.expectedReportRevision,
            checked.expectedRevision,
            checked.action,
            v2 ? (input.expected_content_revision as number) : undefined,
          );
        },
      );
    }
    done();
  });
}
