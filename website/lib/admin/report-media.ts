// Media previews for /ops report detail. Report snapshots hold photo
// references, not viewable links: both photo buckets are private, so a
// reference is turned into a short-lived signed URL here, server side, for an
// admin only, and every view is written to the admin audit log first.
//
import { createGuardedAdminClient, recordAdminRead } from "./client";

export const REPORT_MEDIA_BUCKETS = ["post-images", "private-post-passport-media"] as const;
export type ReportMediaBucket = (typeof REPORT_MEDIA_BUCKETS)[number];

/** Seconds a signed preview URL stays valid. */
export const REPORT_MEDIA_SIGNED_URL_SECONDS = 300;
/** At most this many objects are signed for one report view. */
export const REPORT_MEDIA_MAX_PREVIEWS = 12;

export interface ReportMediaRef {
  bucket: ReportMediaBucket;
  path: string;
}

export interface ReportMediaPreview extends ReportMediaRef {
  url: string;
}

export interface ReportMediaPreviewResult {
  previews: ReportMediaPreview[];
  /** References found in the snapshot that could not be shown. */
  unavailable: number;
  /** Set when nothing could be shown because the view could not be audited. */
  error: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEGMENT = /^[A-Za-z0-9._-]{1,200}$/;
const STORAGE_PATH = /^\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/;

function isBucket(value: unknown): value is ReportMediaBucket {
  return typeof value === "string" && (REPORT_MEDIA_BUCKETS as readonly string[]).includes(value);
}

/**
 * An object path is accepted only when it is a plain relative path inside the
 * reported owner's folder: no traversal, no empty or dot segments, no
 * characters outside a conservative file-name set.
 */
export function safeOwnerObjectPath(path: string, ownerUserId: string | null): string | null {
  if (!ownerUserId || !UUID.test(ownerUserId)) return null;
  if (path.length === 0 || path.length > 1024) return null;
  const segments = path.split("/");
  if (segments.length < 2 || segments.length > 16) return null;
  for (const segment of segments) {
    if (!SEGMENT.test(segment) || segment === "." || segment === "..") return null;
  }
  if (segments[0].toLowerCase() !== ownerUserId.toLowerCase()) return null;
  return path;
}

/**
 * Turns one snapshot reference into a bucket and object path, or null when it
 * is not a photo of the reported owner in one of the two photo buckets.
 *
 * - A Storage URL (public, sign or authenticated form) on this project's
 *   Supabase origin names its bucket; any query (an old token) is dropped.
 * - A bare relative path is a private-post-passport-media object.
 * - Anything else (another host, another bucket, a data: URL) is refused.
 */
export function parseReportMediaRef(
  ref: string,
  options: { supabaseOrigin: string; ownerUserId: string | null; bucket?: string | null },
): ReportMediaRef | null {
  const value = ref.trim();
  if (!value) return null;

  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    let url: URL;
    let origin: string;
    try {
      url = new URL(value);
      origin = new URL(options.supabaseOrigin).origin;
    } catch {
      return null;
    }
    if (url.origin !== origin || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
    if (url.username || url.password) return null;
    const match = STORAGE_PATH.exec(url.pathname);
    if (!match || !isBucket(match[1])) return null;
    if (options.bucket && options.bucket !== match[1]) return null;
    let path: string;
    try {
      path = decodeURIComponent(match[2]);
    } catch {
      return null;
    }
    const safe = safeOwnerObjectPath(path, options.ownerUserId);
    return safe ? { bucket: match[1], path: safe } : null;
  }

  const bucket = options.bucket ?? "private-post-passport-media";
  if (!isBucket(bucket)) return null;
  const safe = safeOwnerObjectPath(value, options.ownerUserId);
  return safe ? { bucket, path: safe } : null;
}

type Candidate = { value: string; bucket: string | null };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isMediaKey(key: string) {
  const lower = key.toLowerCase();
  return lower.includes("url") || lower.includes("image") || lower.includes("avatar") || lower.includes("storage_path");
}

/** Collects candidate media references from a report snapshot (three levels deep). */
export function collectReportMediaCandidates(snapshot: unknown): Candidate[] {
  const found: Candidate[] = [];
  const queue: Array<{ value: unknown; mediaKey: boolean }> = [{ value: snapshot, mediaKey: false }];
  for (let depth = 0; depth < 3 && queue.length > 0; depth += 1) {
    const level = queue.splice(0, queue.length);
    for (const item of level) {
      if (typeof item.value === "string") {
        if (item.mediaKey) found.push({ value: item.value, bucket: null });
        continue;
      }
      if (Array.isArray(item.value)) {
        for (const entry of item.value) queue.push({ value: entry, mediaKey: item.mediaKey });
        continue;
      }
      const record = asRecord(item.value);
      if (!record) continue;
      // A private media descriptor (build_private_media_reference) names its own bucket.
      if (typeof record.storage_path === "string") {
        found.push({ value: record.storage_path, bucket: typeof record.bucket_id === "string" ? record.bucket_id : "" });
        if (typeof record.legacy_public_url === "string") found.push({ value: record.legacy_public_url, bucket: null });
        continue;
      }
      for (const [key, value] of Object.entries(record)) queue.push({ value, mediaKey: isMediaKey(key) });
    }
  }
  return found;
}

/** Parses a snapshot into unique, accepted references and a count of refused ones. */
export function resolveReportMediaRefs(
  snapshot: unknown,
  options: { supabaseOrigin: string; ownerUserId: string | null },
): { refs: ReportMediaRef[]; rejected: number } {
  const refs = new Map<string, ReportMediaRef>();
  let rejected = 0;
  for (const candidate of collectReportMediaCandidates(snapshot)) {
    if (!candidate.value.trim()) continue;
    const ref = parseReportMediaRef(candidate.value, { ...options, bucket: candidate.bucket });
    if (ref) refs.set(`${ref.bucket}/${ref.path}`, ref);
    else rejected += 1;
  }
  return { refs: [...refs.values()], rejected };
}

/**
 * Signs preview URLs for a report's media. Admin only: the guarded client
 * throws for anyone else before a service-role client exists. The view is
 * written to admin_audit_logs before any URL is created; when that write
 * fails, nothing is signed or shown.
 */
export async function signReportMediaPreviews(input: {
  reportId: string;
  refs: ReportMediaRef[];
  rejected: number;
}): Promise<ReportMediaPreviewResult> {
  const supabase = await createGuardedAdminClient();
  const refs = input.refs.slice(0, REPORT_MEDIA_MAX_PREVIEWS);
  const skipped = input.rejected + (input.refs.length - refs.length);
  if (refs.length === 0) return { previews: [], unavailable: skipped, error: null };

  try {
    await recordAdminRead({
      action: "view_report_media",
      targetTable: "content_reports",
      targetId: input.reportId,
      payload: {
        objects: refs.map((ref) => ({ bucket_id: ref.bucket, name: ref.path })),
        expires_in_seconds: REPORT_MEDIA_SIGNED_URL_SECONDS,
      },
    });
  } catch (error) {
    return {
      previews: [],
      unavailable: skipped + refs.length,
      error: error instanceof Error ? error.message : "This view could not be recorded in the audit log, so no media was shown.",
    };
  }

  const previews: ReportMediaPreview[] = [];
  let failed = 0;
  for (const ref of refs) {
    try {
      const { data, error } = await supabase.storage.from(ref.bucket).createSignedUrl(ref.path, REPORT_MEDIA_SIGNED_URL_SECONDS);
      if (error || !data?.signedUrl) failed += 1;
      else previews.push({ ...ref, url: data.signedUrl });
    } catch {
      failed += 1;
    }
  }
  return { previews, unavailable: skipped + failed, error: null };
}
