import type { Metadata } from "next";

import DeleteAccountForm from "@/app/delete-account/delete-account-form";
import { requireUser } from "@/lib/auth/session";

export const metadata: Metadata = {
  title: "Delete Account",
  description: "Authenticated account deletion request page for Saker users.",
  robots: {
    index: false,
    follow: false,
  },
};

// The deletion server action runs on this page: billing, AI retirement,
// storage and database removal can take a while for a large account, and a
// run that is cut off part-way needs operator reconciliation.
export const maxDuration = 300;

// Only fixed messages chosen by a known code; never text from the address bar.
const ERROR_MESSAGES: Record<string, string> = {
  failed: "Account deletion failed. No deletion was confirmed from the website.",
  in_progress: "Account deletion is already in progress. Please wait a few minutes and try again.",
};

export default async function DeleteAccountPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser("/delete-account");
  const resolvedSearchParams = await searchParams;
  const errorCode = typeof resolvedSearchParams.error === "string" ? resolvedSearchParams.error : "";
  const error = Object.hasOwn(ERROR_MESSAGES, errorCode) ? ERROR_MESSAGES[errorCode] : "";

  return (
    <div className="min-h-screen bg-builder-bg px-4 py-16 text-builder-text">
      <div className="mx-auto max-w-2xl">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">
          Authenticated account deletion
        </p>
        <h1 className="mt-3 text-3xl font-semibold">Delete your Saker account</h1>
        <p className="mt-4 text-sm text-builder-muted">
          Signed in as <span className="font-medium text-builder-text">{user.email ?? user.id}</span>
        </p>

        <div className="mt-8 rounded-3xl border border-red-500/40 bg-red-500/10 p-6">
          <h2 className="text-lg font-semibold text-red-100">This action is permanent.</h2>
          <p className="mt-3 text-sm leading-6 text-red-50/90">
            The live deletion flow permanently removes your Saker account and app-controlled cloud
            data handled by the backend. This cannot be undone. If the backend deletion call fails,
            no success message is shown and this page stays in an error state instead.
          </p>
        </div>

        <div className="mt-6 rounded-3xl border border-builder-border bg-builder-surface/80 p-6">
          <h2 className="text-lg font-semibold text-builder-text">What Saker deletes</h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-builder-muted">
            <li>Your Saker authentication account and signed-in access to app-controlled services.</li>
            <li>Your Saker profile, settings, and app-controlled cloud records tied to your account.</li>
            <li>Uploaded media and files stored in Saker-managed cloud storage.</li>
            <li>Social or shared content and related app-controlled records removed by the live backend flow.</li>
          </ul>

          <h2 className="mt-6 text-lg font-semibold text-builder-text">What Saker does not directly delete</h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-builder-muted">
            <li>Apple Health data stored in Apple Health.</li>
            <li>Health Connect data stored in Health Connect.</li>
            <li>Copies of data held by third-party services you connected or imported from.</li>
            <li>
              A Saker Pro subscription. Deleting your account does not cancel it. Cancel it first in
              the App Store (iPhone Settings, your name, Subscriptions) or in Google Play (Play Store,
              Payments and subscriptions), so you are not charged again.
            </li>
          </ul>
        </div>

        <DeleteAccountForm initialError={error} />
      </div>
    </div>
  );
}
