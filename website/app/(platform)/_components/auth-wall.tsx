import Link from "next/link";

import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import {
  buildCreateAccountUrl,
  buildLoginUrl,
} from "@/lib/auth/redirect";

type AuthWallProps = {
  featureName: string;
  nextPath: string;
  description?: string;
  intent?: "use" | "manage";
  showArenaGuestCta?: boolean;
};

const defaultDescriptions = {
  use: "Your account keeps plans, history, settings, and friends private.",
  manage: "Your account keeps profile, privacy, and connection settings private.",
};

export default function AuthWall({
  description,
  featureName,
  intent = "use",
  nextPath,
  showArenaGuestCta = false,
}: AuthWallProps) {
  const actionVerb = intent === "manage" ? "manage" : "use";

  return (
    <section
      aria-labelledby="auth-wall-title"
      className="flex min-h-[min(34rem,calc(100dvh-10rem))] items-center justify-center py-8"
    >
      <div className="w-full max-w-xl rounded-lg border border-white/10 bg-white/[0.04] p-6 shadow-2xl shadow-black/20 sm:p-8">
        <p className="text-xs font-semibold uppercase text-blue-200">
          Saker Account
        </p>
        <h2 id="auth-wall-title" className="mt-3 text-2xl font-semibold text-white sm:text-3xl">
          Sign in to {actionVerb} {featureName}
        </h2>
        <p className="mt-3 text-sm leading-6 text-zinc-400">
          {description ?? defaultDescriptions[intent]}
        </p>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <Link
            href={buildLoginUrl(nextPath)}
            prefetch={false}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#111827]"
          >
            Sign in
          </Link>
          <Link
            href={buildCreateAccountUrl(nextPath)}
            prefetch={false}
            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-200 transition-colors hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#111827]"
          >
            Create account
          </Link>
          {showArenaGuestCta && isArenaEnabled() ? (
            <Link
              href="/arena"
              prefetch={false}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/10 px-4 text-sm font-semibold text-zinc-300 transition-colors hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#111827]"
            >
              Try Arena as Guest
            </Link>
          ) : null}
        </div>
      </div>
    </section>
  );
}
