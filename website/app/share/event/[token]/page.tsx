import type { Metadata } from "next";
import Link from "next/link";

import CopyJoinCode from "@/app/share/event/[token]/copy-join-code";
import { GET_APP_PATH } from "@/lib/app-download";
import { buildLoginUrl } from "@/lib/auth/redirect";
import { getSiteUrl } from "@/lib/site-url";
import { SITE_OPEN_GRAPH_IMAGE, SITE_TWITTER_IMAGE } from "@/lib/site-preview-image";
import { resolveShareToken } from "@/lib/share/resolve-token";

/** /get-app sends a phone to its store when a listing exists, and otherwise says where things stand. */
function getInstallUrl() {
  return GET_APP_PATH;
}

function formatShareDescription(data: Awaited<ReturnType<typeof resolveShareToken>>) {
  const date = data.eventDate ? new Date(data.eventDate).toLocaleDateString() : "Date TBD";
  const location = data.locationString ? ` · ${data.locationString}` : "";
  return `${date}${location}. Open this event in Saker or install the app to view it.`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const data = await resolveShareToken(token);
  const canonicalUrl = `${getSiteUrl()}/share/event/${token}`;

  if (data.tokenStatus === "signin_required") {
    return {
      title: "Saker Event",
      description: "Sign in to Saker to view this event.",
      alternates: {
        canonical: canonicalUrl,
      },
    };
  }

  if (data.tokenStatus !== "active") {
    return {
      title: "Link expired",
      description: "This Saker event link is no longer available.",
      alternates: {
        canonical: canonicalUrl,
      },
    };
  }

  const title = data.eventName ? `${data.eventName} on Saker` : "Saker Event";
  const description = formatShareDescription(data);

  return {
    title,
    description,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      type: "website",
      images: [SITE_OPEN_GRAPH_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [SITE_TWITTER_IMAGE],
    },
  };
}

export default async function ShareEventPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const data = await resolveShareToken(token);
  const canonicalUrl = `${getSiteUrl()}/share/event/${token}`;

  if (data.tokenStatus !== "active") {
    const signIn = data.tokenStatus === "signin_required";
    const title = signIn
      ? "Sign in to view this event"
      : data.tokenStatus === "unavailable" ? "Event not available yet" : "Link expired";
    const message = signIn
      ? "Shared events are visible to people signed in to Saker. Sign in or create a free account, and this link opens again."
      : data.tokenStatus === "unavailable"
        ? "This event exists, but it is not available for sharing yet."
        : "This link is invalid, revoked, or has expired.";

    return (
      <div className="flex min-h-screen items-center justify-center bg-background-dark px-4 py-16 text-white">
        <div className="w-full max-w-xl rounded-3xl border border-border-dark bg-surface-dark/60 p-10 text-center">
          <p className="text-xs uppercase tracking-[0.3em] text-slate-400">Saker share</p>
          <h1 className="mt-4 text-4xl font-headline font-bold uppercase tracking-tight">{title}</h1>
          <p className="mt-4 text-sm leading-7 text-slate-400">{message}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            {signIn ? (
              <Link
                href={buildLoginUrl(`/share/event/${encodeURIComponent(token)}`)}
                className="rounded-2xl bg-primary px-5 py-3 text-sm font-semibold text-white"
              >
                Sign in
              </Link>
            ) : null}
            <Link
              href={GET_APP_PATH}
              className="rounded-2xl bg-primary px-5 py-3 text-sm font-semibold text-white"
            >
              Get Saker
            </Link>
            <Link
              href="/"
              className="rounded-2xl border border-border-dark px-5 py-3 text-sm font-semibold text-white"
            >
              Back to saker.fit
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-background-dark text-white">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(60,131,246,0.18),_transparent_45%)]" />
      <div className="relative mx-auto flex min-h-screen max-w-6xl flex-col justify-center px-4 py-20 sm:px-6 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-[1.3fr_0.7fr] lg:items-center">
          <section className="rounded-[2rem] border border-border-dark bg-surface-dark/60 p-8 shadow-2xl shadow-black/20 sm:p-12">
            <p className="text-xs uppercase tracking-[0.3em] text-slate-400">Saker Event Share</p>
            <h1 className="mt-5 font-headline text-4xl font-bold uppercase tracking-tight sm:text-5xl">
              {data.parentEventName
                ? `${data.parentEventName} \u2014 ${data.eventName ?? "Shared event"}`
                : (data.eventName ?? "Shared event")}
            </h1>
            <p className="mt-5 max-w-2xl text-base leading-8 text-slate-300">
              {formatShareDescription(data)}
            </p>

            <div className="mt-8 grid gap-4 sm:grid-cols-3">
              <div className="rounded-2xl border border-border-dark bg-background-dark/40 p-4">
                <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Date</p>
                <p className="mt-2 text-sm font-semibold text-white">
                  {data.eventDate ? new Date(data.eventDate).toLocaleDateString() : "Date TBD"}
                </p>
              </div>
              <div className="rounded-2xl border border-border-dark bg-background-dark/40 p-4">
                <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Location</p>
                <p className="mt-2 text-sm font-semibold text-white">
                  {data.locationString ?? "Location TBD"}
                </p>
              </div>
              <div className="rounded-2xl border border-border-dark bg-background-dark/40 p-4">
                <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Sport</p>
                <p className="mt-2 text-sm font-semibold text-white">
                  {data.sportKey ?? "Event"}
                </p>
              </div>
            </div>

            {data.metadata && Object.keys(data.metadata).length > 0 ? (
              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                {Object.entries(data.metadata).map(([key, value]) => (
                  <div key={key} className="rounded-2xl border border-border-dark bg-background-dark/40 p-4">
                    <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                      {key.replace(/_/g, " ")}
                    </p>
                    <p className="mt-2 text-sm font-semibold text-white">
                      {Array.isArray(value) ? value.join(", ") : String(value)}
                    </p>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="mt-10 flex flex-wrap gap-3">
              <a
                href={canonicalUrl}
                className="rounded-2xl bg-primary px-5 py-3 text-sm font-semibold text-white transition-transform hover:scale-[1.01]"
              >
                Open in App
              </a>
              <a
                href={getInstallUrl()}
                className="rounded-2xl border border-border-dark px-5 py-3 text-sm font-semibold text-white transition-colors hover:border-primary/50 hover:text-primary"
              >
                Install Saker
              </a>
              <CopyJoinCode token={token} />
            </div>
          </section>

          <aside className="rounded-[2rem] border border-border-dark bg-surface-dark/60 p-8">
            <p className="text-xs uppercase tracking-[0.3em] text-slate-400">Official details</p>
            {data.officialSvgUrl ? (
              <img
                src={data.officialSvgUrl}
                alt=""
                className="mt-6 max-h-20 w-auto max-w-full object-contain"
              />
            ) : null}
            <dl className="mt-6 space-y-5 text-sm text-slate-300">
              <div>
                <dt className="text-xs uppercase tracking-[0.2em] text-slate-500">Distance</dt>
                <dd className="mt-2">
                  {data.canonicalDistanceMeters
                    ? `${(data.canonicalDistanceMeters / 1000).toFixed(1)} km`
                    : "Not provided"}
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-[0.2em] text-slate-500">Official site</dt>
                <dd className="mt-2">
                  {data.websiteUrl ? (
                    <a
                      href={data.websiteUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary hover:underline"
                    >
                      Visit official event website
                    </a>
                  ) : (
                    "Not provided"
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-[0.2em] text-slate-500">Privacy</dt>
                <dd className="mt-2">
                  This page intentionally hides attendee lists, creator identity, and all user data.
                </dd>
              </div>
            </dl>
          </aside>
        </div>
      </div>
    </div>
  );
}
