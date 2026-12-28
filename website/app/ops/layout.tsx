import { headers } from "next/headers";

import AdminShell from "@/app/ops/_components/admin-shell";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { requireAdminPage, requireAdminRolePage } from "@/lib/auth/admin";
import { ADMIN_MFA_PATH } from "@/lib/auth/isAdmin";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const headerStore = await headers();
  const nextPath = getCurrentRequestPath(headerStore.get(CURRENT_PATH_HEADER), "/ops");
  const pathname = nextPath.split(/[?#]/, 1)[0];

  // The second-factor page is the one /ops page an aal1 admin may open. Every
  // other page checks aal2 itself too (layouts do not re-run on client
  // navigation), so this header only chooses the shell.
  if (pathname === ADMIN_MFA_PATH) {
    await requireAdminRolePage(nextPath);
    return <div className="ops-theme min-h-screen bg-builder-bg text-builder-text">{children}</div>;
  }

  await requireAdminPage(nextPath);

  return <AdminShell>{children}</AdminShell>;
}
