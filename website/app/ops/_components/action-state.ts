/** What a small admin form shows after its server action ran. */
export interface OpsActionState {
  status: "idle" | "success" | "error";
  message: string | null;
}

export const INITIAL_OPS_ACTION_STATE: OpsActionState = { status: "idle", message: null };

export const opsSuccess = (message: string): OpsActionState => ({ status: "success", message });

/**
 * An error a person can act on. Admin mutations throw messages that are
 * written for admins (with an audit reference); anything else becomes a
 * plain retry line, so database text never reaches the page.
 */
export function opsFailure(error: unknown, fallback = "That did not work. Please try again."): OpsActionState {
  const message = error instanceof Error ? error.message : "";
  const safe = /^(The audit|Admin operation|The operation may have|Give |Enter |Choose |That |This |Nothing |A reason|Type )/.test(message);
  return { status: "error", message: safe ? message : fallback };
}
