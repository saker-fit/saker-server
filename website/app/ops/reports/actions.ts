"use server";

import { reportDiagnostic } from '@/lib/security/diagnostics';

import { runAdminMutation } from "@/lib/admin/mutate";
import { fromTableByName, rpcByName, rpcNotInSnapshot, type FunctionName } from "@/lib/supabase/typed";
import { isFederationReportAction, type FederationReportAction } from "@/lib/admin/federation-reports";
import type { ReportActionState } from "@/app/ops/reports/action-state";

type AdminSupabaseClient = Parameters<Parameters<typeof runAdminMutation>[0]["mutate"]>[0]["supabase"];
type SocialModerationRow = {
  is_suspended: boolean | null;
  lifted_at: string | null;
  lifted_by_user_id: string | null;
};

const SOCIAL_MODERATION_TARGET_COLUMNS = ["target_user_id", "user_id", "subject_user_id"] as const;

function requireString(formData: FormData, key: string) {
  const value = String(formData.get(key) ?? "").trim();
  if (!value) {
    throw new Error(`Missing ${key}`);
  }
  return value;
}

function optionalString(formData: FormData, key: string) {
  const value = String(formData.get(key) ?? "").trim();
  return value.length > 0 ? value : null;
}

function requireNote(formData: FormData) {
  const note = optionalString(formData, "note");
  if (!note) {
    throw new Error("Reviewer note is required for this action");
  }
  return note;
}

async function callRpc(
  rpcName: FunctionName,
  payload: Record<string, string | null>,
  supabase: AdminSupabaseClient,
) {
  const { data, error } = await rpcByName(supabase, rpcName, payload);
  if (!error) {
    return data;
  }

  reportDiagnostic('ops.report_rpc', 'failed', error);

  throw new Error("Report action could not be completed. Please refresh and try again.");
}

function isMissingColumnError(error: { message?: string | null; details?: string | null; hint?: string | null }) {
  const errorText = [error.message, error.details, error.hint].filter(Boolean).join(" ").toLowerCase();
  return errorText.includes("column") && errorText.includes("does not exist");
}

async function readSocialModerationRow(supabase: AdminSupabaseClient, targetUserId: string) {
  for (const targetColumn of SOCIAL_MODERATION_TARGET_COLUMNS) {
    // The target column is tried by name, so this table is queried loosely.
    const { data, error } = await fromTableByName(supabase, "social_account_moderation")
      .select("is_suspended, lifted_at, lifted_by_user_id")
      .eq(targetColumn, targetUserId)
      .limit(1);

    if (error) {
      if (isMissingColumnError(error)) {
        continue;
      }

      reportDiagnostic('ops.social_verify', 'failed', error);

      throw new Error("Failed to verify social suspension state. Please try again.");
    }

    const row = ((data ?? [])[0] ?? null) as SocialModerationRow | null;
    if (row) {
      return row;
    }
  }

  return null;
}

async function assertSocialSuspensionLifted(supabase: AdminSupabaseClient, targetUserId: string) {
  const moderationRow = await readSocialModerationRow(supabase, targetUserId);
  if (!moderationRow) {
    throw new Error("Social suspension lift did not produce a readable moderation row");
  }

  if (moderationRow.is_suspended || !moderationRow.lifted_at || !moderationRow.lifted_by_user_id) {
    throw new Error(
      "Social suspension lift could not be verified. Please refresh and try again.",
    );
  }
}

function toActionState(status: ReportActionState["status"], message: string | null): ReportActionState {
  return { status, message };
}

function toErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return "Unexpected server error";
}

function buildReportPayload(reportId: string, adminUserId: string, reviewerNote: string | null) {
  return {
    p_report_id: reportId,
    p_actor_user_id: adminUserId,
    p_reviewer_note: reviewerNote,
  };
}

const REPORT_ACTION_SOURCE = "admin";

function isProfileReportTargetType(targetType: string) {
  return targetType === "user_profile" || targetType === "user";
}

type SocialAccountActionTarget = {
  targetUserId: string;
  reportId: string | null;
  auditTargetType: string;
  auditTargetId: string;
};

function resolveSocialAccountActionTarget(
  reportId: string,
  targetType: string,
  targetId: string,
  targetOwnerUserId: string | null,
) : SocialAccountActionTarget {
  if (isProfileReportTargetType(targetType)) {
    return {
      targetUserId: targetId,
      reportId,
      auditTargetType: targetType,
      auditTargetId: targetId,
    };
  }

  if (targetType === "post" || targetType === "comment") {
    if (!targetOwnerUserId) {
      throw new Error("Missing target_owner_user_id for social-account action");
    }

    return {
      targetUserId: targetOwnerUserId,
      reportId: null,
      auditTargetType: "user_profile",
      auditTargetId: targetOwnerUserId,
    };
  }

  return {
    targetUserId: targetOwnerUserId ?? targetId,
    reportId: targetOwnerUserId ? null : reportId,
    auditTargetType: targetOwnerUserId ? "user_profile" : targetType,
    auditTargetId: targetOwnerUserId ?? targetId,
  };
}

function buildTargetPayload(
  rpcName: string,
  reportId: string,
  targetType: string,
  targetKey: "post_id" | "comment_id" | "user_id",
  targetId: string,
  targetOwnerUserId: string | null,
  adminUserId: string,
  reviewerNote: string,
  reportReason: string,
  socialAccountTarget?: SocialAccountActionTarget,
) {
  switch (rpcName) {
    case "hide_post":
      return {
        p_post_id: targetId,
        p_actor_user_id: adminUserId,
        p_reviewer_note: reviewerNote,
        p_hidden_reason: reportReason,
        p_action_source: REPORT_ACTION_SOURCE,
        p_report_id: reportId,
      };
    case "restore_post":
      return {
        p_post_id: targetId,
        p_actor_user_id: adminUserId,
        p_reviewer_note: reviewerNote,
        p_report_id: reportId,
      };
    case "hide_comment":
      return {
        p_comment_id: targetId,
        p_actor_user_id: adminUserId,
        p_reviewer_note: reviewerNote,
        p_hidden_reason: reportReason,
        p_action_source: REPORT_ACTION_SOURCE,
        p_report_id: reportId,
      };
    case "restore_comment":
      return {
        p_comment_id: targetId,
        p_actor_user_id: adminUserId,
        p_reviewer_note: reviewerNote,
        p_report_id: reportId,
      };
    case "suspend_social_account":
      if (!socialAccountTarget) {
        throw new Error("Missing social-account target context for suspend_social_account");
      }

      return {
        p_target_user_id: socialAccountTarget.targetUserId,
        p_actor_user_id: adminUserId,
        p_reviewer_note: reviewerNote,
        p_suspension_reason: reportReason,
        p_action_source: REPORT_ACTION_SOURCE,
        p_report_id: socialAccountTarget.reportId,
      };
    case "lift_social_suspension":
      if (!socialAccountTarget) {
        throw new Error("Missing social-account target context for lift_social_suspension");
      }

      return {
        p_target_user_id: socialAccountTarget.targetUserId,
        p_actor_user_id: adminUserId,
        p_reviewer_note: reviewerNote,
        p_report_id: socialAccountTarget.reportId,
      };
    default:
      throw new Error(`Unsupported target RPC ${rpcName} for ${targetKey}`);
  }
}

async function runReportRpcAction(options: {
  rpcName: FunctionName;
  formData: FormData;
  noteRequired?: boolean;
}) {
  const reportId = requireString(options.formData, "report_id");
  const targetType = requireString(options.formData, "target_type");
  const targetId = requireString(options.formData, "target_id");
  const reviewerNote = options.noteRequired ? requireNote(options.formData) : optionalString(options.formData, "note");

  await runAdminMutation({
    action: options.rpcName,
    targetTable: "content_reports",
    revalidatePaths: ["/ops", "/ops/reports", `/ops/reports/${encodeURIComponent(reportId)}`, "/ops/audit"],
    mutate: async ({ supabase, adminUserId }) => {
      const result = await callRpc(
        options.rpcName,
        buildReportPayload(reportId, adminUserId, reviewerNote),
        supabase,
      );

      return {
        result,
        targetId: reportId,
        payload: {
          rpc: options.rpcName,
          report_id: reportId,
          target_type: targetType,
          target_id: targetId,
          reviewer_note: reviewerNote,
        },
      };
    },
  });
}

async function runTargetRpcAction(options: {
  rpcName: FunctionName;
  formData: FormData;
  targetKey: "post_id" | "comment_id" | "user_id";
}) {
  const reportId = requireString(options.formData, "report_id");
  const targetType = requireString(options.formData, "target_type");
  const targetId = requireString(options.formData, "target_id");
  const targetOwnerUserId = optionalString(options.formData, "target_owner_user_id");
  const reviewerNote = requireNote(options.formData);
  const reportReason = requireString(options.formData, "report_reason");

  await runAdminMutation({
    action: options.rpcName,
    targetTable: "content_reports",
    revalidatePaths: ["/ops", "/ops/reports", `/ops/reports/${encodeURIComponent(reportId)}`, "/ops/audit"],
    mutate: async ({ supabase, adminUserId }) => {
      const socialAccountTarget =
        options.rpcName === "suspend_social_account" || options.rpcName === "lift_social_suspension"
          ? resolveSocialAccountActionTarget(reportId, targetType, targetId, targetOwnerUserId)
          : null;
      const payload = buildTargetPayload(
        options.rpcName,
        reportId,
        targetType,
        options.targetKey,
        targetId,
        targetOwnerUserId,
        adminUserId,
        reviewerNote,
        reportReason,
        socialAccountTarget ?? undefined,
      );
      const result = await callRpc(
        options.rpcName,
        payload,
        supabase,
      );

      if (options.rpcName === "lift_social_suspension") {
        if (!socialAccountTarget) {
          throw new Error("Missing social-account target context for lift verification");
        }

        await assertSocialSuspensionLifted(supabase, socialAccountTarget.targetUserId);
      }

      return {
        result,
        targetId: reportId,
        payload: {
          rpc: options.rpcName,
          report_id: reportId,
          target_type: socialAccountTarget?.auditTargetType ?? targetType,
          target_id: socialAccountTarget?.auditTargetId ?? targetId,
          reviewer_note: reviewerNote,
        },
      };
    },
  });
}

async function runHandledAction(
  label: string,
  fn: () => Promise<void>,
) {
  try {
    await fn();
    return toActionState("success", `${label} completed.`);
  } catch (error) {
    return toActionState("error", toErrorMessage(error));
  }
}

/** Hides or shows an event someone added (app migration 20261226131000), and closes the report. */
async function runMemberEventAction(formData: FormData, hide: boolean) {
  const reportId = requireString(formData, "report_id");
  const eventId = requireString(formData, "target_id");
  const reviewerNote = requireNote(formData);
  if (requireString(formData, "target_type") !== "member_event") throw new Error("This report is not about an event.");
  const action = hide ? "hide_member_event" : "show_member_event";
  const payload = { report_id: reportId, target_type: "member_event", target_id: eventId, reviewer_note: reviewerNote };

  await runAdminMutation({
    action,
    targetTable: "content_reports",
    revalidatePaths: ["/ops", "/ops/races", "/ops/reports", `/ops/reports/${encodeURIComponent(reportId)}`, "/ops/audit"],
    intent: { targetId: reportId, payload },
    mutate: async ({ supabase, adminUserId }) => {
      const now = new Date().toISOString();
      const event = await supabase
        .from("event_instances")
        .update(hide ? { approval_status: "rejected", hidden_at: now } : { approval_status: "approved" })
        .eq("id", eventId)
        .eq("approval_status", hide ? "approved" : "rejected")
        .not("place_id", "is", null)
        .select("id");
      if (event.error) throw new Error("The event could not be changed. Please try again.");
      if (!event.data?.length) throw new Error(hide ? "Nothing changed: the event is not public now." : "Nothing changed: the event is not hidden now.");
      const report = await supabase
        .from("content_reports")
        .update({
          status: "resolved",
          reviewer_user_id: adminUserId,
          reviewer_note: reviewerNote,
          resolution_code: `action_${action}`,
          resolved_at: now,
        })
        .eq("id", reportId)
        .eq("target_type", "member_event")
        .eq("target_id", eventId)
        .select("id");
      if (report.error || !report.data?.length) throw new Error("The event was changed, but the report is still open. Resolve it by hand.");
      return { result: null, targetId: reportId, payload };
    },
  });
}

export async function hideMemberEventAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Event hidden", () => runMemberEventAction(formData, true));
}

export async function showMemberEventAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Event shown again", () => runMemberEventAction(formData, false));
}

export async function markReportUnderReviewAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Report marked under review", async () => {
    await runReportRpcAction({ rpcName: "mark_report_under_review", formData });
  });
}

export async function resolveReportNoActionAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Report resolved with no action", async () => {
    await runReportRpcAction({
      rpcName: "resolve_report_no_action",
      formData,
      noteRequired: true,
    });
  });
}

export async function dismissReportAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Report dismissed", async () => {
    await runReportRpcAction({ rpcName: "dismiss_report", formData, noteRequired: true });
  });
}

export async function hidePostAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Post hidden", async () => {
    await runTargetRpcAction({ rpcName: "hide_post", formData, targetKey: "post_id" });
  });
}

export async function restorePostAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Post restored", async () => {
    await runTargetRpcAction({ rpcName: "restore_post", formData, targetKey: "post_id" });
  });
}

export async function hideCommentAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Comment hidden", async () => {
    await runTargetRpcAction({ rpcName: "hide_comment", formData, targetKey: "comment_id" });
  });
}

export async function restoreCommentAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Comment restored", async () => {
    await runTargetRpcAction({ rpcName: "restore_comment", formData, targetKey: "comment_id" });
  });
}

export async function suspendSocialAccountAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Social account suspended", async () => {
    await runTargetRpcAction({
      rpcName: "suspend_social_account",
      formData,
      targetKey: "user_id",
    });
  });
}

export async function liftSocialSuspensionAction(_: ReportActionState, formData: FormData) {
  return runHandledAction("Social suspension lifted", async () => {
    await runTargetRpcAction({
      rpcName: "lift_social_suspension",
      formData,
      targetKey: "user_id",
    });
  });
}
/**
 * Closes a report about someone on another Saker server. "block_server"
 * also refuses that whole server from now on (every follow of anyone there
 * ends and its posts leave everyone's feed) and closes its other open reports.
 */
export async function resolveFederationReportAction(_: ReportActionState, formData: FormData) {
  const action = String(formData.get("fed_action") ?? "");
  const labels: Record<FederationReportAction, string> = {
    resolve: "Report resolved",
    dismiss: "Report dismissed",
    block_server: "Server blocked",
  };
  if (!isFederationReportAction(action)) {
    return toActionState("error", "Unknown action");
  }
  return runHandledAction(labels[action], async () => {
    const reportId = requireString(formData, "report_id");
    const note = requireNote(formData);
    if (note.length > 1000) {
      throw new Error("Keep the note under 1,000 characters");
    }
    await runAdminMutation({
      action: `federation_report_${action}`,
      targetTable: "saker_fed.reports",
      revalidatePaths: ["/ops", "/ops/reports", "/ops/audit"],
      intent: { targetId: reportId, payload: { action, note } },
      mutate: async ({ supabase }) => {
        const { data, error } = await rpcNotInSnapshot(supabase, "admin_resolve_federation_report", {
          p_report_id: reportId,
          p_action: action,
          p_note: note,
        });
        if (error) {
          reportDiagnostic("ops.federation_report", "failed", error);
          throw new Error("Report action could not be completed. Please refresh and try again.");
        }
        const server =
          data && typeof data === "object" && !Array.isArray(data)
            ? String((data as Record<string, unknown>).server ?? "")
            : "";
        return {
          result: data,
          targetId: reportId,
          payload: { rpc: "admin_resolve_federation_report", report_id: reportId, action, server, reviewer_note: note },
        };
      },
    });
  });
}
