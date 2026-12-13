import { notFound, redirect } from "next/navigation";

import { ADMIN_MFA_PATH, ADMIN_MFA_REQUIRED_MESSAGE, getAdminAccess } from "@/lib/auth/isAdmin";
import { normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import { requireUser } from "@/lib/auth/session";

export class AdminMfaRequiredError extends Error {
  readonly code = "admin_mfa_required";

  constructor() {
    super(ADMIN_MFA_REQUIRED_MESSAGE);
    this.name = "AdminMfaRequiredError";
  }
}

export function adminMfaUrl(nextPath: string) {
  const params = new URLSearchParams({ next: normalizeInternalRedirectPath(nextPath, "/ops") });
  return `${ADMIN_MFA_PATH}?${params.toString()}`;
}

/** Every /ops page: an admin on an aal2 session, else the second-factor page. */
export async function requireAdminPage(nextPath: string) {
  const user = await requireUser(nextPath);
  const access = await getAdminAccess(user.id);

  if (access === "needs_mfa") {
    redirect(adminMfaUrl(nextPath));
  }
  if (access !== "admin") {
    notFound();
  }

  return user;
}

/**
 * Only the second-factor page itself: an admin role is enough (aal1), so an
 * admin can enrol or verify a factor. Hands out no privilege.
 */
export async function requireAdminRolePage(nextPath: string) {
  const user = await requireUser(nextPath);
  const access = await getAdminAccess(user.id);

  if (access === "denied") {
    notFound();
  }

  return { user, verified: access === "admin" };
}

/** Every admin server action and route: aal2 or refuse. */
export async function requireAdminAction() {
  const user = await requireUser("/ops");
  const access = await getAdminAccess(user.id);

  if (access === "needs_mfa") {
    throw new AdminMfaRequiredError();
  }
  if (access !== "admin") {
    throw new Error("Forbidden");
  }

  return user;
}
