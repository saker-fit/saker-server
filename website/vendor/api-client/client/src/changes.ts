import {
  array,
  boolean,
  id,
  nullable,
  number,
  object,
  text,
  timestamp,
  type Decoder,
} from './contracts.js';

// The approval-gated changeset API. Every domain shares one request and result
// shape; each domain's commands and payload schemas live in the tool contract's
// changeDomains.<domain>.commands.
export const changeDomains = [
  'weight',
  'water',
  'nutrition',
  'workouts',
  'recovery',
  'planner',
  'programs',
] as const;
export type ChangeDomain = (typeof changeDomains)[number];
export interface ChangeRequestItem {
  domain: ChangeDomain;
  command: string;
  entity_id?: string;
  expected_version: number;
  payload: Record<string, unknown>;
}
export interface ChangePreviewRequest {
  request_id: string;
  summary?: string;
  changes: ChangeRequestItem[];
}
export interface ChangeApplyRequest {
  preview_id: string;
}
export interface ChangeEffect {
  domain: ChangeDomain;
  entity_type: string;
  id: string;
  version: number;
  deleted: boolean;
}
export interface ChangePreviewItem {
  index: number;
  domain: ChangeDomain;
  command: string;
  entity_type: string;
  entity_id: string;
  expected_version: number;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  effects: ChangeEffect[];
}
interface Reviewed {
  preview_id: string;
  expires_at: string;
  summary: string | null;
  changes: ChangePreviewItem[];
}
export interface ChangePreview extends Reviewed {
  status: 'preview';
}
export interface ChangePending extends Reviewed {
  status: 'pending';
}
export interface ChangeApplied {
  status: 'applied';
  preview_id: string;
  duplicate: boolean;
  effects: ChangeEffect[];
}
export interface ChangeExpired {
  status: 'expired';
  preview_id: string;
  expires_at: string;
}
export interface ChangeRefusal {
  status: 'conflict' | 'rejected';
  code: string;
  index: number | null;
}
export type ChangeResult =
  ChangePreview | ChangePending | ChangeApplied | ChangeExpired | ChangeRefusal;

export const maximumChanges = 8;
export const maximumChangesetBytes = 524288;

const version = (v: unknown): number => {
  const n = number(v);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new TypeError('Invalid revision');
  return n;
};
const domain = (v: unknown): ChangeDomain => {
  const d = text(v);
  if (!(changeDomains as readonly string[]).includes(d))
    throw new TypeError('Invalid domain');
  return d as ChangeDomain;
};
function record(v: unknown): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v))
    throw new TypeError('Invalid change');
  return v as Record<string, unknown>;
}
const json: Decoder<Record<string, unknown>> = (v) =>
  structuredClone(record(v));
function keys(
  v: Record<string, unknown>,
  allowed: string[],
  required = allowed,
): void {
  if (
    Object.keys(v).some((k) => !allowed.includes(k)) ||
    required.some((k) => !Object.hasOwn(v, k))
  )
    throw new TypeError('Invalid fields');
}

export function validateChangeRequest(action: string, value: unknown): void {
  const r = record(value);
  if (action === 'apply' || action === 'status') {
    keys(r, ['preview_id']);
    id(r.preview_id);
    return;
  }
  if (action !== 'preview') throw new TypeError('Invalid action');
  keys(r, ['request_id', 'summary', 'changes'], ['request_id', 'changes']);
  id(r.request_id);
  if (r.summary !== undefined && text(r.summary).length > 280)
    throw new TypeError('Invalid summary');
  if (
    !Array.isArray(r.changes) ||
    r.changes.length < 1 ||
    r.changes.length > maximumChanges ||
    new TextEncoder().encode(JSON.stringify(r)).length > maximumChangesetBytes
  )
    throw new TypeError('Invalid changes');
  const targets = new Set<string>();
  for (const value of r.changes as unknown[]) {
    const c = record(value);
    keys(
      c,
      ['domain', 'command', 'entity_id', 'expected_version', 'payload'],
      ['domain', 'command', 'expected_version', 'payload'],
    );
    domain(c.domain);
    if (!/^[a-z_]{1,64}$/.test(text(c.command)))
      throw new TypeError('Invalid command');
    const base = version(c.expected_version);
    record(c.payload);
    // Only a create (version 0) may leave its identity to the server.
    if (c.entity_id === undefined) {
      if (base !== 0) throw new TypeError('Missing target');
    } else {
      const target = id(c.entity_id);
      if (targets.has(target)) throw new TypeError('Duplicate target');
      targets.add(target);
    }
  }
}

const effectDecoder = object({
  domain,
  entity_type: text,
  id,
  version,
  deleted: boolean,
});
const previewItemDecoder = object({
  index: version,
  domain,
  command: text,
  entity_type: text,
  entity_id: id,
  expected_version: version,
  before: nullable(json),
  after: nullable(json),
  effects: array(effectDecoder, 64),
});
const reviewedDecoder = object({
  preview_id: id,
  expires_at: timestamp,
  summary: nullable(text),
  changes: array(previewItemDecoder, maximumChanges),
});

export function changeResultDecoder(v: unknown): ChangeResult {
  const r = record(v);
  if (r.status === 'conflict' || r.status === 'rejected')
    return {
      status: r.status,
      code: text(r.code),
      index: nullable(version)(r.index),
    };
  if (r.status === 'applied')
    return {
      status: 'applied',
      preview_id: id(r.preview_id),
      duplicate: boolean(r.duplicate),
      effects: array(effectDecoder, maximumChanges * 64)(r.effects),
    };
  if (r.status === 'expired')
    return {
      status: 'expired',
      preview_id: id(r.preview_id),
      expires_at: timestamp(r.expires_at),
    };
  if (r.status !== 'preview' && r.status !== 'pending')
    throw new TypeError('Invalid change result');
  const reviewed = reviewedDecoder(r);
  if (
    reviewed.changes.length === 0 ||
    reviewed.changes.some((c, i) => c.index !== i)
  )
    throw new TypeError('Incomplete preview');
  return { status: r.status, ...reviewed };
}
