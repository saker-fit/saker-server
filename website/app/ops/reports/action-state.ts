export interface ReportActionState {
  status: "idle" | "success" | "error";
  message: string | null;
}

export const INITIAL_REPORT_ACTION_STATE: ReportActionState = {
  status: "idle",
  message: null,
};