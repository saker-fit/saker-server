import Link from "next/link";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import AppDownloadPanel from "@/components/app-download/AppDownloadPanel";
import { appDownloadLinks, platformFromUserAgent } from "@/lib/app-download";

import SignOutForm from "@/components/auth/SignOutForm";
import { buildLoginUrl, normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import {
  ONBOARDING_PATH,
  onboardingUrl,
  resolveOnboardingStep,
  stepBefore,
  visibleSteps,
  type OnboardingStep,
} from "@/lib/onboarding/rules";
import { loadOnboardingState, type OnboardingState } from "@/lib/onboarding/state";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { AboutStep, FinishStep, ModulesStep, PrivacyStep, ProfileStep } from "./steps";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Set up Saker",
  robots: { index: false, follow: false },
};

const TITLES: Record<OnboardingStep, string> = {
  profile: "Your profile",
  modules: "What will you use Saker for?",
  privacy: "Privacy",
  about: "About you",
  finish: "Finish setting up",
};

const PROGRESS_WIDTHS: Record<string, string> = {
  "1/4": "w-1/4",
  "2/4": "w-2/4",
  "3/4": "w-3/4",
  "4/4": "w-full",
  "1/5": "w-1/5",
  "2/5": "w-2/5",
  "3/5": "w-3/5",
  "4/5": "w-4/5",
  "5/5": "w-full",
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen justify-center bg-builder-bg px-4 py-10 text-builder-text sm:items-center sm:py-16">
      <section className="w-full max-w-lg rounded-3xl border border-builder-border bg-builder-surface/80 p-6 sm:p-8">{children}</section>
    </main>
  );
}

/**
 * First-run setup for accounts that haven't finished it in the app or here
 * (user_profiles.onboarding_completed_at is empty). Each step saves on Next,
 * so leaving and coming back resumes with what was saved.
 */
export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = normalizeInternalRedirectPath(typeof params.next === "string" ? params.next : null, "/dashboard");
  const safeNext = next.startsWith(ONBOARDING_PATH) ? "/dashboard" : next;

  let user: Awaited<ReturnType<typeof getSessionUser>> = null;
  let state: OnboardingState | null = null;
  try {
    user = await getSessionUser();
    if (user) state = await loadOnboardingState(await createSupabaseServerClient(), user.id);
  } catch {
    state = null;
  }
  if (!user) redirect(buildLoginUrl(onboardingUrl(null, safeNext)));
  if (!state) {
    return (
      <Shell>
        <h1 className="text-2xl font-semibold">Setup is unavailable</h1>
        <p role="alert" className="mt-4 text-sm text-builder-muted">Could not load setup. Please retry.</p>
        <Link href={onboardingUrl(null, safeNext)} className="mt-6 inline-block text-sm font-semibold text-builder-accent">
          Retry
        </Link>
      </Shell>
    );
  }
  if (state.profile.completedAt) {
    if (params.done !== "1") redirect(safeNext);
    const platform = platformFromUserAgent((await headers()).get("user-agent"));
    const firstName = state.profile.displayName.split(/\s+/)[0];
    return (
      <Shell>
        <p className="text-xs uppercase text-builder-muted">Setup complete</p>
        <h1 className="mt-3 text-2xl font-semibold sm:text-3xl">
          {firstName ? `You're all set, ${firstName}` : "You're all set"}
        </h1>
        <p className="mt-3 text-sm leading-6 text-builder-muted">
          Your Saker account is ready. Plan and review training here on the web, and log workouts on your phone.
        </p>
        <Link
          href={safeNext}
          prefetch={false}
          className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-builder-accent px-4 py-3 text-sm font-semibold text-white"
        >
          Continue to Saker
        </Link>
        <section className="mt-8 border-t border-builder-border pt-6" aria-labelledby="get-app-heading">
          <h2 id="get-app-heading" className="text-base font-semibold">
            Get the Saker app
          </h2>
          <div className="mt-4">
            <AppDownloadPanel links={appDownloadLinks()} platform={platform} />
          </div>
        </section>
      </Shell>
    );
  }

  const step = resolveOnboardingStep(params.step, {
    hasDisplayName: Boolean(state.profile.displayName),
    socialEnabled: state.modules.social,
  });
  const steps = visibleSteps(state.modules.social);
  const position = steps.indexOf(step) + 1;
  const previous = stepBefore(step, state.modules.social);

  return (
    <Shell>
      <div className="flex items-center justify-between gap-4 text-sm">
        {previous ? (
          <Link href={onboardingUrl(previous, safeNext)} className="text-builder-muted hover:text-white">
            ← Back
          </Link>
        ) : (
          <span className="text-xs uppercase text-builder-muted">Set up Saker</span>
        )}
        <SignOutForm>
          <button type="submit" className="text-builder-muted hover:text-white">
            Sign out
          </button>
        </SignOutForm>
      </div>
      <p className="mt-6 text-xs uppercase text-builder-muted">
        Step {position} of {steps.length}
      </p>
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={steps.length}
        aria-valuenow={position}
        className="mt-2 h-1 rounded-full bg-builder-border"
      >
        {/* The site CSP blocks inline style attributes, so widths are classes. */}
        <div className={`h-1 rounded-full bg-builder-accent ${PROGRESS_WIDTHS[`${position}/${steps.length}`] ?? "w-full"}`} />
      </div>
      <h1 className="mt-5 text-2xl font-semibold sm:text-3xl">{TITLES[step]}</h1>
      <div className="mt-5">
        {step === "profile" ? <ProfileStep next={safeNext} profile={state.profile} /> : null}
        {step === "modules" ? <ModulesStep next={safeNext} modules={state.modules} /> : null}
        {step === "privacy" ? (
          <PrivacyStep next={safeNext} preset={state.profile.privacyPreset} dailyRecap={state.modules.dailyRecap} />
        ) : null}
        {step === "about" ? <AboutStep next={safeNext} profile={state.profile} /> : null}
        {step === "finish" ? <FinishStep next={safeNext} profile={state.profile} /> : null}
      </div>
      {step === "profile" ? (
        <p className="mt-6 text-xs text-builder-muted">
          Setup takes about a minute and only your name is required. Sign out if you want to exit now.
        </p>
      ) : null}
    </Shell>
  );
}
