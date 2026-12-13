import type { Metadata } from "next";
import { cookies } from "next/headers";

import { getSiteUrl } from "@/lib/site-url";
import ClearAssistantBrowserData from "@/components/auth/ClearAssistantBrowserData";
import AccountDeletion from "@/site-pages/AccountDeletion";

const DELETE_ACCOUNT_SUCCESS_COOKIE = "delete-account-success";

export const metadata: Metadata = {
  title: "Account Deletion",
  description:
    "Public account deletion information for Saker, including the signed-in deletion request path and external-system exclusions.",
  alternates: {
    canonical: `${getSiteUrl()}/account-deletion`,
  },
};

export default async function AccountDeletionRoute() {
  const cookieStore = await cookies();
  const receipt = cookieStore.get(DELETE_ACCOUNT_SUCCESS_COOKIE)?.value ?? "";
  const receiptPending = receipt === "pending" || /^pending:[A-Za-z0-9_-]{1,80}$/.test(receipt);
  const deleted = receipt === "1" || receiptPending;

  return <>
    {deleted ? <ClearAssistantBrowserData /> : null}
    <AccountDeletion deleted={deleted} receiptPending={receiptPending} requestReference={receiptPending && receipt.startsWith("pending:") ? receipt.slice(8) : null} />
  </>;
}
