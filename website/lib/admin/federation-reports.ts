import { reportDiagnostic } from "../security/diagnostics.ts";
import { rpcNotInSnapshot } from "../supabase/typed.ts";

/**
 * Reports about posts and comments from people on other Saker servers
 * (`saker_fed.reports`, app migration 20261210100000). They are not in
 * `content_reports` because the post lives on the other server; the report
 * keeps a copy of what the reporter saw.
 */
export interface FederationReport {
  id: string;
  targetType: "remote_post" | "remote_comment";
  postId: string;
  commentId: string | null;
  /** `name@their.server` of the post's or the comment's author. */
  handle: string;
  /** The server "Block" cuts off: the one that sent the text, once the database names it. */
  server: string;
  /** For a comment: the server its post is on, which sent the comment and the name under it. */
  postServer: string | null;
  reason: string;
  reporterUserId: string | null;
  reporterNote: string | null;
  status: string;
  resolution: string | null;
  serverBlocked: boolean;
  createdAt: string;
  resolvedAt: string | null;
  openReportsForServer: number;
  /** Text the reporter saw: the post's title and caption, or the comment. */
  shownText: string[];
  /** Pictures on the post; counted only, never loaded from the other server. */
  pictureCount: number;
  /** "reporter" when the comment was not stored here and the app's copy was kept. */
  commentFrom: string | null;
}

export const FEDERATION_REPORT_ACTIONS = ["resolve", "dismiss", "block_server"] as const;
export type FederationReportAction = (typeof FEDERATION_REPORT_ACTIONS)[number];

export function isFederationReportAction(value: string): value is FederationReportAction {
  return (FEDERATION_REPORT_ACTIONS as readonly string[]).includes(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function normalizeFederationReport(row: Record<string, unknown>): FederationReport | null {
  const id = text(row.id);
  const postId = text(row.target_id);
  const targetType = row.target_type;
  if (!id || !postId || (targetType !== "remote_post" && targetType !== "remote_comment")) {
    return null;
  }
  const snapshot =
    row.snapshot && typeof row.snapshot === "object" && !Array.isArray(row.snapshot)
      ? (row.snapshot as Record<string, unknown>)
      : {};
  const shownText =
    targetType === "remote_post"
      ? [text(snapshot.title), text(snapshot.caption)]
      : [text(snapshot.comment_body), text(snapshot.post_caption) ? `On the post: ${snapshot.post_caption}` : null];
  const open = Number(row.open_reports_for_server);
  return {
    id,
    targetType,
    postId,
    commentId: text(row.remote_comment_id),
    handle: text(row.handle) ?? "unknown",
    server: text(row.server) ?? "unknown",
    postServer: targetType === "remote_comment" ? text(snapshot.post_server) : null,
    reason: text(row.reason) ?? "other",
    reporterUserId: text(row.reporter_user_id),
    reporterNote: text(row.reporter_note),
    status: text(row.status) ?? "open",
    resolution: text(row.resolution),
    serverBlocked: row.server_blocked === true,
    createdAt: text(row.created_at) ?? "",
    resolvedAt: text(row.resolved_at),
    openReportsForServer: Number.isFinite(open) ? open : 0,
    shownText: shownText.filter((line): line is string => line !== null),
    pictureCount: Array.isArray(snapshot.image_urls) ? snapshot.image_urls.length : 0,
    commentFrom: text(snapshot.comment_from),
  };
}

export type FederationReportsRead =
  | { kind: "ok"; reports: FederationReport[] }
  /** The database update that adds these reports is not applied yet. */
  | { kind: "missing" }
  | { kind: "failed" };

function isMissingFunction(error: { code?: string } | null) {
  return error?.code === "PGRST202" || error?.code === "42883";
}

/** Reads the queue with an admin client the caller already checked. */
export async function readFederationReports(
  client: unknown,
  status: "open" | "all",
): Promise<FederationReportsRead> {
  try {
    const { data, error } = await rpcNotInSnapshot(client, "admin_federation_reports", {
      p_status: status,
      p_limit: 100,
    });
    if (error) {
      if (isMissingFunction(error)) return { kind: "missing" };
      reportDiagnostic("admin.federation_reports", "failed", error);
      return { kind: "failed" };
    }
    const rows = Array.isArray(data) ? data : [];
    return {
      kind: "ok",
      reports: rows
        .map((row) => normalizeFederationReport((row ?? {}) as Record<string, unknown>))
        .filter((report): report is FederationReport => report !== null),
    };
  } catch (error) {
    reportDiagnostic("admin.federation_reports", "failed", error);
    return { kind: "failed" };
  }
}
