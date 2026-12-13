/** Shapes shared by the tools route and the chat UI. */
export type AssistantErrorCode =
  | "invalid"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "expired"
  | "too_large"
  | "rejected"
  | "rate_limited"
  | "tool_unavailable"
  | "waking";

export interface ApprovalChange {
  title: string;
  before: unknown;
  after: unknown;
}
export interface ApprovalCard {
  kind: "plan" | "changes";
  preview_id: string;
  expires_at: string;
  summary: string;
  changes: ApprovalChange[];
}
export interface ApplyReceipt {
  status: "applied";
  preview_id: string;
  duplicate: boolean;
  change_count: number;
}

export type ToolRouteResponse =
  | { ok: true; result: Record<string, unknown>; card?: ApprovalCard }
  | { ok: false; error: { code: AssistantErrorCode; message: string } };
export type ApplyRouteResponse =
  | { ok: true; receipt: ApplyReceipt }
  | { ok: false; error: { code: AssistantErrorCode; message: string } };
export type ToolListResponse =
  | { enabled: true; tools: string[] }
  | { enabled: false; tools: [] }
  | { ok: false; error: { code: AssistantErrorCode; message: string } };
