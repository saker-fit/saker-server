import { createHash } from 'node:crypto';

import { ApiError } from './errors.js';

export const maximumPublicationReviewBytes = 256 * 1024;
export const maximumPublicationMediaBytes = 8 * 1024 * 1024;
export type PublicationAudience = 'private' | 'followers' | 'public';

export interface PublicationMediaManifest {
  readonly mime_type: 'image/png';
  readonly width: number;
  readonly height: number;
  readonly byte_length: number;
  readonly sha256: string;
}

export interface WorkoutPublicationReview {
  readonly publication_version: 1;
  readonly caption: string;
  readonly audience: PublicationAudience;
  readonly projection: Readonly<Record<string, unknown>>;
  readonly media: readonly PublicationMediaManifest[];
}

export interface ValidatedPublicationReview {
  readonly review: WorkoutPublicationReview;
  /** Exact validated UTF-8 input, not JCS or a federation envelope. */
  readonly reviewJson: string;
  readonly sha256: string;
}

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Strict disclosure boundary. Private feed/workout/RPC records are never
 * accepted as this input. Caller identity and issued assets are checked later
 * by the authenticated operation; parsing does not confer consent or trust. */
export function parseWorkoutPublicationReview(
  input: Uint8Array,
): ValidatedPublicationReview {
  if (
    input.byteLength === 0 ||
    input.byteLength > maximumPublicationReviewBytes ||
    (input[0] === 239 && input[1] === 187 && input[2] === 191)
  )
    fail();
  const bytes = Buffer.from(input);
  let reviewJson: string;
  let parsed: unknown;
  try {
    reviewJson = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    parsed = JSON.parse(reviewJson) as unknown;
    rejectDuplicateKeys(reviewJson);
  } catch {
    fail();
  }
  const value = object(parsed, [
    'publication_version',
    'caption',
    'audience',
    'projection',
    'media',
  ]);
  if (
    value.publication_version !== 1 ||
    !['private', 'followers', 'public'].includes(value.audience as string)
  )
    fail();
  text(value.caption, 5000, true, true);
  projection(value.projection);
  if (!Array.isArray(value.media) || value.media.length > 10) fail();
  for (const raw of value.media) {
    const media = object(raw, [
      'mime_type',
      'width',
      'height',
      'byte_length',
      'sha256',
    ]);
    if (
      media.mime_type !== 'image/png' ||
      typeof media.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(media.sha256)
    )
      fail();
    integer(media.width, 1, 1200);
    integer(media.height, 1, 1200);
    integer(media.byte_length, 1, maximumPublicationMediaBytes);
  }
  freeze(value);
  return Object.freeze({
    review: value as unknown as WorkoutPublicationReview,
    reviewJson,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
}

/** JSON.parse checks grammar but silently discards earlier duplicate members.
 * Walk the valid source too, so no discarded private bytes enter exact storage. */
export function rejectDuplicateKeys(source: string): void {
  let cursor = 0;
  let nodes = 0;
  const whitespace = () => {
    while (/\s/.test(source[cursor] ?? '') && cursor < source.length) cursor++;
  };
  const stringToken = (): string => {
    const start = cursor++;
    while (cursor < source.length) {
      const character = source[cursor++];
      if (character === '\\') cursor++;
      else if (character === '"') return source.slice(start, cursor);
    }
    return fail();
  };
  const visit = (depth: number): void => {
    if (depth > 32 || ++nodes > 4096) fail();
    whitespace();
    const first = source[cursor];
    if (first === '{') {
      cursor++;
      whitespace();
      const keys = new Set<string>();
      if (source[cursor] !== '}') {
        for (;;) {
          const key = JSON.parse(stringToken()) as unknown;
          if (typeof key !== 'string' || keys.has(key)) fail();
          keys.add(key);
          whitespace();
          if (source[cursor++] !== ':') fail();
          visit(depth + 1);
          whitespace();
          if (source[cursor] !== ',') break;
          cursor++;
          whitespace();
        }
      }
      if (source[cursor++] !== '}') fail();
    } else if (first === '[') {
      cursor++;
      whitespace();
      if (source[cursor] !== ']') {
        for (;;) {
          visit(depth + 1);
          whitespace();
          if (source[cursor] !== ',') break;
          cursor++;
        }
      }
      if (source[cursor++] !== ']') fail();
    } else if (first === '"') stringToken();
    else {
      const start = cursor;
      while (cursor < source.length && !/[\s,}\]]/.test(source[cursor] ?? ''))
        cursor++;
      if (cursor === start) fail();
    }
  };
  visit(0);
  whitespace();
  if (cursor !== source.length) fail();
}

function projection(input: unknown): void {
  if (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    (input as Record<string, unknown>).kind === 'activity_summary'
  ) {
    const value = object(
      input,
      ['schema_version', 'kind', 'metrics_version', 'evidence_class'],
      ['title', 'local_date', 'sport', 'duration_seconds', 'distance_meters'],
    );
    if (
      value.schema_version !== 1 ||
      value.metrics_version !== 'activity-elapsed-distance-v1' ||
      value.evidence_class !== 'self_claimed'
    )
      fail();
    // Share the exact calendar/text/duration checks, never a private serializer.
    const { distance_meters: distance, ...common } = value;
    projection({
      ...common,
      kind: 'workout_summary',
      metrics_version: 'external-load-volume-v1',
    });
    if (
      'distance_meters' in value &&
      (typeof distance !== 'number' ||
        !Number.isFinite(distance) ||
        distance < 0 ||
        distance > 100000000)
    )
      fail();
    return;
  }
  if (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    (input as Record<string, unknown>).kind === 'routine_template'
  ) {
    routineProjection(input);
    return;
  }
  if (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    (input as Record<string, unknown>).kind === 'comparison_summary'
  ) {
    comparisonProjection(input);
    return;
  }
  if (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    (input as Record<string, unknown>).kind === 'passport_result'
  ) {
    passportProjection(input);
    return;
  }
  const value = object(
    input,
    ['schema_version', 'kind', 'metrics_version', 'evidence_class'],
    [
      'title',
      'local_date',
      'sport',
      'working_set_count',
      'duration_seconds',
      'external_load_volume_kg',
      'exercise_references',
    ],
  );
  if (
    value.schema_version !== 1 ||
    value.kind !== 'workout_summary' ||
    value.metrics_version !== 'external-load-volume-v1' ||
    value.evidence_class !== 'self_claimed'
  )
    fail();
  if ('title' in value) text(value.title, 200);
  if ('local_date' in value) calendarDate(value.local_date);
  if (
    'sport' in value &&
    (typeof value.sport !== 'string' ||
      !/^[a-z][a-z0-9_]{0,39}$/.test(value.sport))
  )
    fail();
  if ('working_set_count' in value) integer(value.working_set_count, 0, 100000);
  if ('duration_seconds' in value) integer(value.duration_seconds, 0, 604800);
  if ('external_load_volume_kg' in value) {
    const volume = value.external_load_volume_kg;
    if (
      typeof volume !== 'number' ||
      !Number.isFinite(volume) ||
      volume < 0 ||
      volume > 1e12
    )
      fail();
  }
  if ('exercise_references' in value) {
    if (
      !Array.isArray(value.exercise_references) ||
      value.exercise_references.length > 100
    )
      fail();
    for (const raw of value.exercise_references) exerciseReference(raw);
  }
}

/** Exact proleptic Gregorian YYYY-MM-DD; no time zone or offset inference. */
export function isPublicationCalendarDate(input: unknown): input is string {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input))
    return false;
  const year = Number(input.slice(0, 4));
  const month = Number(input.slice(5, 7));
  const day = Number(input.slice(8, 10));
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
function calendarDate(input: unknown): string {
  if (!isPublicationCalendarDate(input)) fail();
  return input;
}

function catalogReference(raw: unknown): void {
  const ref = object(raw, ['kind', 'namespace', 'key']);
  if (ref.kind !== 'catalog') fail();
  exerciseReference(raw);
}

/** Self-claimed derived training comparison. Metrics are already aggregated;
 * no session, set, body-weight or date-level history crosses this boundary. */
function comparisonProjection(input: unknown): void {
  const value = object(input, [
    'schema_version',
    'kind',
    'metrics_version',
    'evidence_class',
    'taxonomy_version',
    'window',
    'algorithm_version',
    'metrics',
  ]);
  if (
    value.schema_version !== 1 ||
    value.kind !== 'comparison_summary' ||
    value.metrics_version !== 1 ||
    value.evidence_class !== 'self_claimed' ||
    value.taxonomy_version !== 1 ||
    value.algorithm_version !== 1
  )
    fail();
  const window = object(value.window, ['start', 'end']);
  if (calendarDate(window.start) > calendarDate(window.end)) fail();
  if (
    !Array.isArray(value.metrics) ||
    value.metrics.length === 0 ||
    value.metrics.length > 50
  )
    fail();
  for (const raw of value.metrics) {
    const metric = object(raw, ['exercise', 'metric', 'value', 'unit']);
    catalogReference(metric.exercise);
    const expectedUnit =
      metric.metric === 'sessions'
        ? 'count'
        : metric.metric === 'best_1rm_kg' || metric.metric === 'volume_kg'
          ? 'kg'
          : undefined;
    if (expectedUnit === undefined || metric.unit !== expectedUnit) fail();
    if (expectedUnit === 'count') integer(metric.value, 0, 100000);
    else number(metric.value, 1e12);
  }
}

const passportEvidence = new Set([
  'self_claimed',
  'device_correlated',
  'issuer_verified',
]);
/** Issuer URIs are HTTPS, or one reserved owned loopback HTTP origin used only
 * by the disposable synthetic pair. No path parameters, credentials or query. */
export function isPassportIssuerUri(input: unknown): input is string {
  if (
    typeof input !== 'string' ||
    input.length > 512 ||
    !/^[\x21-\x7e]+$/.test(input)
  )
    return false;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return false;
  }
  const loopback =
    url.protocol === 'http:' &&
    url.hostname === '127.0.0.1' &&
    Number(url.port) >= 57000 &&
    Number(url.port) <= 59999;
  return (
    (url.protocol === 'https:' || loopback) &&
    url.href === input &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    !url.hostname.endsWith('.') &&
    url.pathname !== '/' &&
    !url.pathname.endsWith('/')
  );
}
function passportProjection(input: unknown): void {
  const value = object(input, [
    'schema_version',
    'kind',
    'metrics_version',
    'evidence_class',
    'event',
    'result',
    'issuer_attestation',
  ]);
  if (
    value.schema_version !== 1 ||
    value.kind !== 'passport_result' ||
    value.metrics_version !== 1 ||
    !passportEvidence.has(value.evidence_class as string)
  )
    fail();
  const event = object(value.event, ['issuer', 'event_id', 'name', 'date']);
  if (!isPassportIssuerUri(event.issuer)) fail();
  const issuer = event.issuer;
  if (
    typeof event.event_id !== 'string' ||
    !event.event_id.startsWith(`${issuer}/events/`) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(
      event.event_id.slice(`${issuer}/events/`.length),
    )
  )
    fail();
  text(event.name, 200);
  calendarDate(event.date);
  const result = object(value.result, ['metric', 'value']);
  if (
    !['time_s', 'distance_m', 'reps', 'weight_kg'].includes(
      result.metric as string,
    )
  )
    fail();
  number(result.value, 1e12);
  if (value.issuer_attestation !== null) {
    const attestation = object(value.issuer_attestation, [
      'key_id',
      'signature',
    ]);
    if (
      typeof attestation.key_id !== 'string' ||
      !attestation.key_id.startsWith(`${issuer}#key-`) ||
      !/^[1-9][0-9]{0,5}$/.test(
        attestation.key_id.slice(`${issuer}#key-`.length),
      ) ||
      typeof attestation.signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(attestation.signature)
    )
      fail();
  }
}

function exerciseReference(raw: unknown): void {
  const ref = object(raw, ['kind'], ['namespace', 'key', 'reference', 'label']);
  if (ref.kind === 'catalog') {
    object(raw, ['kind', 'namespace', 'key']);
    if (
      typeof ref.namespace !== 'string' ||
      ref.namespace.length > 1024 ||
      typeof ref.key !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}(?:@[1-9][0-9]{0,8})?$/.test(ref.key)
    )
      fail();
    let url: URL;
    try {
      url = new URL(ref.namespace);
    } catch {
      fail();
    }
    if (
      url.protocol !== 'https:' ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.port ||
      url.pathname !== '/catalog/exercises' ||
      ref.namespace !== `${url.origin}/catalog/exercises`
    )
      fail();
  } else if (ref.kind === 'authored') {
    object(raw, ['kind', 'reference', 'label']);
    if (typeof ref.reference !== 'string' || !uuid.test(ref.reference)) fail();
    text(ref.label, 200);
  } else fail();
}

function routineProjection(input: unknown): void {
  const value = object(
    input,
    ['schema_version', 'kind', 'template_version', 'exercises'],
    ['title', 'instructions'],
  );
  if (
    value.schema_version !== 1 ||
    value.template_version !== 1 ||
    value.kind !== 'routine_template' ||
    !Array.isArray(value.exercises) ||
    value.exercises.length > 100
  )
    fail();
  if ('title' in value) text(value.title, 200);
  if ('instructions' in value) text(value.instructions, 5000, false, true);
  let sets = 0;
  const authored = new Map<string, string>();
  for (const raw of value.exercises) {
    const exercise = object(
      raw,
      ['definition'],
      ['instructions', 'rest_seconds', 'warmup_rest_seconds', 'sets'],
    );
    exerciseReference(exercise.definition);
    const definition = exercise.definition as Record<string, unknown>;
    if (definition.kind === 'authored') {
      const id = definition.reference as string,
        label = definition.label as string;
      if (authored.has(id) && authored.get(id) !== label) fail();
      authored.set(id, label);
    }
    if ('instructions' in exercise)
      text(exercise.instructions, 2000, false, true);
    if ('rest_seconds' in exercise) integer(exercise.rest_seconds, 0, 86400);
    if ('warmup_rest_seconds' in exercise)
      integer(exercise.warmup_rest_seconds, 0, 86400);
    if ('sets' in exercise) {
      if (
        !Array.isArray(exercise.sets) ||
        exercise.sets.length > 100 ||
        (sets += exercise.sets.length) > 300
      )
        fail();
      for (const rawSet of exercise.sets) {
        const set = object(
          rawSet,
          [],
          [
            'target_reps',
            'target_reps_max',
            'target_weight_kg',
            'target_rpe',
            'set_type',
          ],
        );
        if (Object.keys(set).length === 0) fail();
        if ('target_reps' in set) integer(set.target_reps, 0, 10000);
        if ('target_reps_max' in set && set.target_reps_max !== null)
          integer(set.target_reps_max, 1, 10000);
        if ('target_weight_kg' in set) number(set.target_weight_kg, 10000);
        if ('target_rpe' in set) number(set.target_rpe, 10);
        if (
          'set_type' in set &&
          !['N', 'W', 'D', 'F'].includes(set.set_type as string)
        )
          fail();
      }
    }
  }
}
function number(input: unknown, maximum: number): void {
  if (
    typeof input !== 'number' ||
    !Number.isFinite(input) ||
    input < 0 ||
    input > maximum
  )
    fail();
}
function object(
  input: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Object.prototype
  )
    fail();
  const value = input as Record<string, unknown>;
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some(
      (key) => !required.includes(key) && !optional.includes(key),
    )
  )
    fail();
  return value;
}
function integer(input: unknown, minimum: number, maximum: number): void {
  if (
    typeof input !== 'number' ||
    !Number.isSafeInteger(input) ||
    input < minimum ||
    input > maximum
  )
    fail();
}
/** Shared publication/recipient summary title semantics: Unicode scalars. */
export function validatePublicationTitle(input: unknown): void {
  text(input, 200);
}

function text(
  input: unknown,
  maximum: number,
  allowEmpty = false,
  allowLines = false,
): void {
  if (typeof input !== 'string' || (!allowEmpty && !input.trim())) fail();
  // Count Unicode scalars, matching the client's rune bound, not graphemes.
  let count = 0;
  for (const character of input) {
    const point = character.codePointAt(0);
    if (
      point === undefined ||
      ++count > maximum ||
      (point >= 0xd800 && point <= 0xdfff) ||
      point === 127 ||
      (point < 32 && !(allowLines && [9, 10, 13].includes(point)))
    )
      fail();
  }
}
function freeze(input: unknown): void {
  if (input !== null && typeof input === 'object') {
    for (const value of Object.values(input)) freeze(value);
    Object.freeze(input);
  }
}
function fail(): never {
  throw new ApiError(
    400,
    'invalid_publication_review',
    'permanent_request',
    'The publication review is invalid or unsupported.',
  );
}
