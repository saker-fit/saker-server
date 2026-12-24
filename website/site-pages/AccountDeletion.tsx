import React from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

const LAST_UPDATED = "December 21, 2026";

export default function AccountDeletion({ deleted = false, receiptPending = false, requestReference = null }: { deleted?: boolean; receiptPending?: boolean; requestReference?: string | null }) {
  return (
    <div className="min-h-screen bg-background-dark text-white">
      <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="mb-8 inline-flex items-center gap-2 text-sm text-slate-400 transition-colors hover:text-primary"
        >
          <ArrowLeft size={16} />
          Back to Home
        </Link>

        <h1 className="mb-8 font-headline text-4xl font-bold uppercase tracking-tight text-white">
          Account Deletion
        </h1>

        {deleted ? (
          <div className="mb-8 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-4">
            <p className="text-sm font-medium text-emerald-100">
              {receiptPending ? "Your Saker account deletion was verified. The final receipt still needs server reconciliation; do not sign in and try to delete again." : "Your deletion request completed through the Saker backend flow."} Apple Health,
              Health Connect, and other external systems manage their own copies separately.
            </p>
            {receiptPending && <p className="mt-3 text-sm text-emerald-100">Save your request reference{requestReference ? <>: <code>{requestReference}</code></> : ""}. Contact <a className="underline" href="mailto:support@saker.fit">support@saker.fit</a> if you need the final receipt.</p>}
          </div>
        ) : null}

        <div className="prose prose-invert prose-slate max-w-none space-y-6 text-slate-300">
          <p className="font-mono text-sm text-slate-500">Last Updated: {LAST_UPDATED}</p>

          <section className="space-y-4">
            <h2 className="text-xl font-bold uppercase tracking-wide text-white">
              How Account Deletion Works
            </h2>
            <p>
              In the Saker app, go to <strong className="text-white">Settings &gt; Account &gt; Delete Account</strong>{" "}
              and enter your password again to confirm. On the web, sign in and go to{" "}
              <Link href="/delete-account" className="text-primary hover:underline">
                saker.fit/delete-account
              </Link>{" "}
              and confirm the request. Both send the request to the same deletion flow for your Saker account.
            </p>
            <p>
              The deletion flow is permanent. We confirm deletion only after its data steps and
              authentication removal are verified. If those checks succeed but the final receipt
              cannot be recorded, we show that distinction and a support reference rather than
              asking you to sign back into a deleted account.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold uppercase tracking-wide text-white">
              App-Controlled Data Saker Deletes
            </h2>
            <ul className="ml-4 list-disc list-inside space-y-2">
              <li>Your Saker authentication account and access to Saker cloud-backed services.</li>
              <li>Your Saker profile, settings, and app-controlled cloud records tied to that account.</li>
              <li>Uploaded images and files stored in Saker-managed cloud storage.</li>
              <li>Posts, comments, and other app-controlled shared content removed by the backend deletion flow.</li>
              <li>AI connection access and discretionary connection records. Minimal security tombstones and durable deletion/audit receipts are retained to prevent identity reassignment and duplicate operations.</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold uppercase tracking-wide text-white">
              External Systems Saker Does Not Directly Delete
            </h2>
            <p>
              Deleting your Saker account does not automatically delete data stored in external
              systems that Saker does not control.
            </p>
            <ul className="ml-4 list-disc list-inside space-y-2">
              <li>Apple Health data stored inside Apple Health.</li>
              <li>Health Connect data stored inside Health Connect.</li>
              <li>Data copies or exports held by Hevy, Strong, MacroFactor, Strava, or other third-party systems.</li>
              <li>Your Garmin Connect account, and planned workouts you sent there. Deleting your Saker account does delete the Garmin data Saker received and your Garmin sign-in at Saker.</li>
              <li>Data an AI assistant you connected with Connect AI already received, and your separate Auth0 connection sign-in.</li>
              <li>Data the AI provider you chose with your own API key already received.</li>
              <li>Copies of your posts, comments and profile that other Saker servers already received. Saker tells those servers you left, but cannot delete what they keep.</li>
              <li>Browser-local drafts or files you previously downloaded.</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold uppercase tracking-wide text-white">
              What Saker Keeps After Deletion
            </h2>
            <p>A few records are kept, without your email address:</p>
            <ul className="ml-4 list-disc list-inside space-y-2">
              <li>
                Foods you added to the shared food database stay available to other users, without your account ID.
                Reports of incorrect food data are kept without your account ID.
              </li>
              <li>
                A record that your deletion was requested and completed, holding your account ID and the
                dates. It contains no IP address or device information.
              </li>
              <li>
                Safety and moderation records, for 365 days and then deleted. Reports others made about you keep only
                the account ID, reason, outcome and dates. If we took action on your account or content, the report,
                the reported content and our decision are kept so the action can be enforced and reviewed.
              </li>
              <li>
                If your account was suspended when you deleted it, a one-way coded fingerprint of your email address
                (not the address itself) for 365 days, so a new account with the same email address starts with the
                same suspension.
              </li>
              <li>
                A minimal identifier for each Connect AI connection, so it can never be reassigned to another
                account. It holds no workout or health data.
              </li>
              <li>
                Encrypted backups taken before the deletion, until they expire. Each backup is deleted
                after 31 days.
              </li>
            </ul>
            <p>
              Deleting your account or the app does not cancel a Saker Pro subscription. Cancel it in your App Store
              or Google Play account.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold uppercase tracking-wide text-white">
              If You Cannot Sign In
            </h2>
            <p>
              Contact{" "}
              <a href="mailto:support@saker.fit" className="text-primary hover:underline">
                support@saker.fit
              </a>{" "}
              from the email address on the account so we can help verify ownership and delete it for you.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
