
import { reportDiagnostic } from '../security/diagnostics.ts';
import { createGuardedAdminClient } from "./client";
import { opsPageRange } from "./pagination";

const OFFICIAL_EVENT_SELECT =
  "id, name, sport_key, date, start_at_utc, timezone_name, latitude, longitude, location, distance_category, canonical_distance_meters, website_url, official_svg_url, status, parent_event_id, metadata, badge_hash, badge_style_version, badge_config, created_at, updated_at";

export async function getSportTypes() {
  const supabase = await createGuardedAdminClient();
  const { data, error } = await supabase
    .from("sport_types")
    .select("key, display_name")
    .eq("is_active", true)
    .order("display_name", { ascending: true });

  if (error) {
    reportDiagnostic('admin.query', 'failed', error);
    throw new Error("Failed to fetch sport types. Please try again.");
  }
  return data ?? [];
}

export async function getOfficialEvents(filters: {
  search?: string;
  sportKey?: string;
  status?: string;
  page?: number;
}) {
  const supabase = await createGuardedAdminClient();
  let query = supabase
    .from("official_events")
    .select(OFFICIAL_EVENT_SELECT)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false })
    .range(...opsPageRange(filters.page));

  if (filters.search) {
    query = query.ilike("name", `%${filters.search}%`);
  }
  if (filters.sportKey) {
    query = query.eq("sport_key", filters.sportKey);
  }
  if (filters.status) {
    query = query.eq("status", filters.status);
  }

  const { data, error } = await query;
  if (error) {
    reportDiagnostic('admin.query', 'failed', error);
    throw new Error("Failed to fetch official events. Please try again.");
  }
  return data ?? [];
}

export async function getOfficialEventOptions() {
  const supabase = await createGuardedAdminClient();
  const { data, error } = await supabase
    .from("official_events")
    .select("id, name, sport_key, date, parent_event_id, status")
    .eq("status", "active")
    .order("name", { ascending: true });

  if (error) {
    reportDiagnostic('admin.query', 'failed', error);
    throw new Error("Failed to fetch official event options. Please try again.");
  }
  return data ?? [];
}

export async function getOfficialEventById(id: string | null) {
  if (!id) return null;

  const supabase = await createGuardedAdminClient();
  const { data, error } = await supabase
    .from("official_events")
    .select(OFFICIAL_EVENT_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (error) {
    reportDiagnostic('admin.query', 'failed', error);
    throw new Error("Failed to fetch official event. Please try again.");
  }
  return data;
}

export async function getOfficialEventDetail(id: string) {
  return getOfficialEventById(id);
}

export async function getEventInstances(filters: {
  search?: string;
  visibility?: string;
  status?: string;
  page?: number;
}) {
  const supabase = await createGuardedAdminClient();
  let query = supabase
    .from("event_instances")
    .select(
      "id, official_event_id, name, sport_key, date, location_string, visibility, status, duplicate_of_event_instance_id, created_at, updated_at",
    )
    .order("date", { ascending: false })
    .order("id", { ascending: false })
    .range(...opsPageRange(filters.page));

  if (filters.search) {
    query = query.ilike("name", `%${filters.search}%`);
  }
  if (filters.visibility) {
    query = query.eq("visibility", filters.visibility);
  }
  if (filters.status) {
    query = query.eq("status", filters.status);
  }

  const { data, error } = await query;
  if (error) {
    reportDiagnostic('admin.query', 'failed', error);
    throw new Error("Failed to fetch event instances. Please try again.");
  }
  return data ?? [];
}

export async function getShareTokens(filters: { token?: string; page?: number }) {
  const supabase = await createGuardedAdminClient();
  let query = supabase
    .from("event_share_tokens")
    .select("token, event_instance_id, created_by_user_id, created_at, expires_at, revoked_at")
    .order("created_at", { ascending: false })
    .order("token", { ascending: false })
    .range(...opsPageRange(filters.page));

  if (filters.token) {
    query = query.ilike("token", `%${filters.token}%`);
  }

  const { data, error } = await query;
  if (error) {
    reportDiagnostic('admin.query', 'failed', error);
    throw new Error("Failed to fetch share tokens. Please try again.");
  }
  return data ?? [];
}

export async function getAuditLogs(filters: {
  adminUserId?: string;
  action?: string;
  targetTable?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  operationId?: string;
  journalStatus?: string;
}) {
  const supabase = await createGuardedAdminClient();
  let query = supabase
    .from("admin_audit_logs")
    .select("id, admin_user_id, action, target_table, target_id, payload, created_at")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(...opsPageRange(filters.page));

  if (filters.adminUserId) {
    query = query.eq("admin_user_id", filters.adminUserId);
  }
  if (filters.operationId) query = query.eq("id", filters.operationId);
  if (["pending", "failed", "succeeded"].includes(filters.journalStatus ?? "")) query = query.eq("payload->>status", filters.journalStatus);
  if (filters.action) {
    query = query.eq("action", filters.action);
  }
  if (filters.targetTable) {
    query = query.eq("target_table", filters.targetTable);
  }
  if (filters.dateFrom) {
    query = query.gte("created_at", `${filters.dateFrom}T00:00:00.000Z`);
  }
  if (filters.dateTo) {
    query = query.lte("created_at", `${filters.dateTo}T23:59:59.999Z`);
  }

  const { data, error } = await query;
  if (error) {
    reportDiagnostic('admin.query', 'failed', error);
    throw new Error("Failed to fetch audit logs. Please try again.");
  }
  return data ?? [];
}
