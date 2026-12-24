
import { reportDiagnostic } from '../security/diagnostics.ts';
import { getSupabaseUrl } from "@/lib/supabase/env";
import { createGuardedAdminClient } from "./client";
import { opsPageRange } from "./pagination";
import {
  resolveReportMediaRefs,
  signReportMediaPreviews,
  type ReportMediaPreviewResult,
  type ReportMediaRef,
} from "./report-media";

type JsonObject = Record<string, unknown>;
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface AdminReport {
  id: string;
  targetType: string;
  targetId: string;
  reason: string;
  status: string;
  createdAt: string;
  updatedAt: string | null;
  reviewedAt: string | null;
  reviewerUserId: string | null;
  reviewerNote: string | null;
  resolutionState: string | null;
  reporterUserId: string | null;
  reporterNote: string | null;
  targetOwnerUserId: string | null;
  targetOwnerPayload: JsonValue | null;
  targetOwnerSnapshot: JsonObject | null;
  targetPreviewPayload: JsonValue | null;
  targetPreviewSnapshot: JsonObject | null;
  sameTargetReportCount: number;
  /** Photo references in the snapshot; signed only on the detail page. */
  mediaRefs: ReportMediaRef[];
  /** Snapshot references that are not a photo of the reported owner in a photo bucket. */
  mediaRefsRejected: number;
  raw: JsonObject;
}

export interface AdminModerationLogEntry {
  id: string;
  action: string;
  reportId: string | null;
  targetType: string | null;
  targetId: string | null;
  reviewerUserId: string | null;
  note: string | null;
  createdAt: string;
  payload: JsonObject | null;
  raw: JsonObject;
}

export interface AdminAuditLogEntry {
  id: string;
  action: string;
  targetTable: string;
  targetId: string;
  adminUserId: string;
  createdAt: string;
  payload: JsonObject | null;
}

export interface AdminReportDetail {
  report: AdminReport;
  sameTargetHistory: AdminReport[];
  moderationLogs: AdminModerationLogEntry[];
  adminAuditLogs: AdminAuditLogEntry[];
  media: ReportMediaPreviewResult;
}

function asObject(value: unknown): JsonObject | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as JsonObject;
}

function parseEmbeddedJson(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return value;
  }

  const startsLikeJson = trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith('"');
  if (!startsLikeJson) {
    return value;
  }

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

function asJsonValue(value: unknown): JsonValue | null {
  if (value === null) {
    return null;
  }

  if (typeof value === "string") {
    const parsed = parseEmbeddedJson(value);
    if (parsed !== value) {
      return asJsonValue(parsed);
    }
    return value;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (Array.isArray(value)) {
    return value as JsonValue[];
  }

  if (typeof value === "object") {
    return value as { [key: string]: JsonValue };
  }

  return null;
}

function readString(record: JsonObject, keys: string[], fallback = ""): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return fallback;
}

function readNullableString(record: JsonObject, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
}

function readNumber(record: JsonObject, keys: string[], fallback = 0): number {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return fallback;
}

function readObject(record: JsonObject, keys: string[]): JsonObject | null {
  for (const key of keys) {
    const value = asObject(record[key]);
    if (value) {
      return value;
    }
  }
  return null;
}

function readJsonValue(record: JsonObject, keys: string[]): JsonValue | null {
  for (const key of keys) {
    const value = asJsonValue(record[key]);
    if (value !== null) {
      return value;
    }
  }

  return null;
}

function reportMedia(snapshot: JsonValue | null, ownerUserId: string | null) {
  if (!snapshot) {
    return { refs: [], rejected: 0 };
  }
  let supabaseOrigin: string;
  try {
    supabaseOrigin = getSupabaseUrl();
  } catch {
    return { refs: [], rejected: 0 };
  }
  return resolveReportMediaRefs(snapshot, { supabaseOrigin, ownerUserId });
}

function normalizeReport(row: JsonObject): AdminReport {
  const targetPreviewPayload = readJsonValue(row, [
    "target_preview_snapshot",
    "target_snapshot",
    "preview_snapshot",
    "target_preview",
    "snapshot",
    "reported_target_snapshot",
    "target_payload",
  ]);
  const targetOwnerPayload = readJsonValue(row, [
    "target_owner_snapshot",
    "owner_snapshot",
    "target_owner",
    "owner",
    "target_user_snapshot",
  ]);
  const targetPreviewSnapshot = asObject(targetPreviewPayload);
  const targetOwnerUserId = readNullableString(row, ["target_owner_user_id", "owner_user_id", "subject_user_id"]);
  const media = reportMedia(targetPreviewPayload, targetOwnerUserId);

  return {
    id: readString(row, ["id"]),
    targetType: readString(row, ["target_type", "report_target_type"]),
    targetId: readString(row, ["target_id", "report_target_id"]),
    reason: readString(row, ["reason", "report_reason"], "unknown"),
    status: readString(row, ["status", "review_status"], "open"),
    createdAt: readString(row, ["created_at"]),
    updatedAt: readNullableString(row, ["updated_at"]),
    reviewedAt: readNullableString(row, ["reviewed_at", "resolved_at"]),
    reviewerUserId: readNullableString(row, ["reviewer_user_id", "reviewed_by", "resolved_by"]),
    reviewerNote: readNullableString(row, [
      "reviewer_note",
      "review_notes",
      "resolution_note",
      "admin_note",
      "note",
    ]),
    resolutionState: readNullableString(row, [
      "resolution_state",
      "resolution",
      "resolution_result",
      "action_taken",
    ]),
    reporterUserId: readNullableString(row, ["reporter_user_id", "user_id", "created_by_user_id"]),
    reporterNote: readNullableString(row, ["reporter_note", "report_note", "details", "note"]),
    targetOwnerUserId,
    targetOwnerPayload,
    targetOwnerSnapshot: asObject(targetOwnerPayload),
    targetPreviewPayload,
    targetPreviewSnapshot,
    sameTargetReportCount: readNumber(row, [
      "same_target_report_count",
      "report_count",
      "target_report_count",
    ], 1),
    mediaRefs: media.refs,
    mediaRefsRejected: media.rejected,
    raw: row,
  };
}

function normalizeModerationLogEntry(row: JsonObject): AdminModerationLogEntry {
  return {
    id: readString(row, ["id"]),
    action: readString(row, ["action", "rpc_name"], "unknown"),
    reportId: readNullableString(row, ["report_id"]),
    targetType: readNullableString(row, ["target_type"]),
    targetId: readNullableString(row, ["target_id"]),
    reviewerUserId: readNullableString(row, ["reviewer_user_id", "admin_user_id", "actor_user_id"]),
    note: readNullableString(row, ["reviewer_note", "admin_note", "note"]),
    createdAt: readString(row, ["created_at"]),
    payload: readObject(row, ["payload", "metadata"]),
    raw: row,
  };
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!item.id || seen.has(item.id)) {
      return false;
    }
    seen.add(item.id);
    return true;
  });
}

const TARGET_LABELS: Record<string, string> = { user_profile: "user", club_post: "club post", member_event: "event" };

/** What a report is about, in words. */
export const reportTargetLabel = (targetType: string) => TARGET_LABELS[targetType] ?? targetType;

export async function getReportsQueue(filters: {
  status?: string;
  targetType?: string;
  reason?: string;
  page?: number;
}): Promise<AdminReport[]> {
  const supabase = await createGuardedAdminClient();
  let query = supabase.from("content_reports").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }).range(...opsPageRange(filters.page));

  if (filters.status) {
    query = query.eq("status", filters.status);
  }
  if (filters.targetType) {
    query = query.eq("target_type", filters.targetType);
  }
  if (filters.reason) {
    query = query.ilike("reason", `%${filters.reason}%`);
  }

  const { data, error } = await query;
  if (error) {
    reportDiagnostic('admin.reports', 'failed', error);
    throw new Error("Failed to fetch reports. Please try again.");
  }

  return (data ?? []).map((row) => normalizeReport((row ?? {}) as JsonObject));
}

export async function getReportDetail(id: string): Promise<AdminReportDetail | null> {
  const supabase = await createGuardedAdminClient();
  const { data: reportRow, error: reportError } = await supabase
    .from("content_reports")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (reportError) {
    reportDiagnostic('admin.reports', 'failed', reportError);
    throw new Error("Failed to fetch report detail. Please try again.");
  }

  if (!reportRow) {
    return null;
  }

  const report = normalizeReport((reportRow ?? {}) as JsonObject);

  const [sameTargetResponse, moderationByReportResponse, moderationByTargetResponse, adminAuditResponse] = await Promise.all([
    supabase
      .from("content_reports")
      .select("*")
      .eq("target_type", report.targetType)
      .eq("target_id", report.targetId)
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("moderation_action_log")
      .select("*")
      .eq("report_id", report.id)
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("moderation_action_log")
      .select("*")
      .eq("target_type", report.targetType)
      .eq("target_id", report.targetId)
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("admin_audit_logs")
      .select("id, admin_user_id, action, target_table, target_id, payload, created_at")
      .eq("target_id", report.id)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  if (sameTargetResponse.error) {
    reportDiagnostic('admin.reports', 'failed', sameTargetResponse.error);
    throw new Error("Failed to fetch same-target history. Please try again.");
  }

  const sameTargetHistory = (sameTargetResponse.data ?? []).map((row) => normalizeReport((row ?? {}) as JsonObject));

  const moderationLogRows: JsonObject[] = [];
  if (moderationByReportResponse.error) {
    reportDiagnostic('admin.reports', 'failed', moderationByReportResponse.error);
  } else {
    moderationLogRows.push(...((moderationByReportResponse.data ?? []) as JsonObject[]));
  }
  if (moderationByTargetResponse.error) {
    reportDiagnostic('admin.reports', 'failed', moderationByTargetResponse.error);
  } else {
    moderationLogRows.push(...((moderationByTargetResponse.data ?? []) as JsonObject[]));
  }

  const moderationLogs = dedupeById(moderationLogRows.map((row) => normalizeModerationLogEntry(row))).sort(
    (left, right) => right.createdAt.localeCompare(left.createdAt),
  );

  if (adminAuditResponse.error) {
    reportDiagnostic('admin.reports', 'failed', adminAuditResponse.error);
    throw new Error("Failed to fetch related admin audit logs. Please try again.");
  }

  const adminAuditLogs = (adminAuditResponse.data ?? []).map((row) => {
    const record = (row ?? {}) as JsonObject;
    return {
      id: readString(record, ["id"]),
      action: readString(record, ["action"], "unknown"),
      targetTable: readString(record, ["target_table"], "content_reports"),
      targetId: readString(record, ["target_id"]),
      adminUserId: readString(record, ["admin_user_id"]),
      createdAt: readString(record, ["created_at"]),
      payload: readObject(record, ["payload"]),
    } satisfies AdminAuditLogEntry;
  });

  // Signed last, after every read above succeeded; the view is audited first.
  const media = await signReportMediaPreviews({
    reportId: report.id,
    refs: report.mediaRefs,
    rejected: report.mediaRefsRejected,
  });

  return {
    report: {
      ...report,
      sameTargetReportCount: Math.max(report.sameTargetReportCount, sameTargetHistory.length),
    },
    sameTargetHistory,
    moderationLogs,
    adminAuditLogs,
    media,
  };
}

export async function getOpenReportCount(): Promise<number> {
  const supabase = await createGuardedAdminClient();
  const { count, error } = await supabase
    .from("content_reports")
    .select("id", { count: "exact", head: true })
    .eq("status", "open");

  if (error) {
    reportDiagnostic('admin.reports', 'failed', error);
    return 0;
  }

  return count ?? 0;
}
