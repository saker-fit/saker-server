/**
 * Why the sign-in service sent the account-link callback an error instead of a
 * code. Only these fixed reasons ever reach the page; the provider's own text
 * is matched here and never shown, logged or forwarded.
 */
export type ProviderRefusal = "api_access" | "access_denied" | "login_required" | "unavailable" | "other";

const REASONS = new Set<ProviderRefusal>(["api_access", "access_denied", "login_required", "unavailable", "other"]);

export function providerRefusalReason(error: string | null, description: string | null): ProviderRefusal | undefined {
  if (!error) return undefined;
  // Auth0: an application without access to the default-audience API (its Application Access policy).
  if (/is not authorized to access resource server/i.test(description ?? "")) return "api_access";
  switch (error) {
    case "access_denied":
      return "access_denied";
    case "login_required":
    case "interaction_required":
    case "consent_required":
      return "login_required";
    case "server_error":
    case "temporarily_unavailable":
      return "unavailable";
    default:
      return "other";
  }
}

export function providerRefusalMessage(reason: string | undefined): string {
  switch (REASONS.has(reason as ProviderRefusal) ? (reason as ProviderRefusal) : "other") {
    case "api_access":
      return "The AI connection sign-in service is not set up to let Saker request access yet, so it refused the sign-in. If you run this Saker server: in Auth0, open APIs → https://saker.fit/mcp → Application Access and allow user access for all applications, then connect again.";
    case "access_denied":
      return "The sign-in was cancelled or refused. Connect again and finish signing in to your AI connection identity.";
    case "login_required":
      return "The sign-in service needs you to sign in again. Connect again and complete the sign-in page.";
    case "unavailable":
      return "The sign-in service was temporarily unavailable. Wait a minute, then connect again.";
    case "other":
      return "The sign-in service returned an error, so nothing was linked. Connect again; if it keeps happening, the sign-in service's settings need checking.";
  }
}
