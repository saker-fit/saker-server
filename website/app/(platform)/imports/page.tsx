import { headers } from "next/headers";
import Link from "next/link";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import { Card, formatNumber } from "@/app/(platform)/_components/analysis-ui";
import DataExportButton from "@/app/(platform)/_components/DataExportButton";
import StravaImport from "@/app/(platform)/imports/_components/StravaImport";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { loadImportCounts, type ImportCountKey, type ImportCounts } from "@/lib/imports/import-centre-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata = {
  title: "Import & export",
  description: "Bring your history into Saker from other apps and files, and download everything Saker holds for you.",
};

export const dynamic = "force-dynamic";

const linkClass =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14] disabled:cursor-wait disabled:opacity-70";

function Imported({ counts, which, noun }: { counts: ImportCounts; which: ImportCountKey; noun: string }) {
  const count = counts[which];
  return (
    <p className="text-sm text-zinc-400">
      {count === null
        ? "How many have been imported could not be counted just now."
        : count === 0
          ? `Nothing imported this way yet.`
          : `${formatNumber(count)} ${noun} in Saker came from here.`}
    </p>
  );
}

function Source({
  id,
  eyebrow,
  title,
  children,
  actions,
}: {
  id: string;
  eyebrow: string;
  title: string;
  children: React.ReactNode;
  actions: React.ReactNode;
}) {
  return (
    <Card id={id} eyebrow={eyebrow} title={title}>
      <div className="space-y-3 text-sm leading-6 text-zinc-300">{children}</div>
      <div className="mt-4 flex flex-wrap gap-2">{actions}</div>
    </Card>
  );
}

export default async function ImportsPage() {
  const headerStore = await headers();
  const nextPath = getCurrentRequestPath(headerStore.get(CURRENT_PATH_HEADER), "/imports");
  const user = await getSessionUser();
  if (!user) return <AuthWall featureName="Import & export" nextPath={nextPath} />;

  const counts = await loadImportCounts(await createSupabaseServerClient(), user.id);

  return (
    <main className="mx-auto w-full max-w-[1100px] space-y-5 px-4 py-5 sm:px-6 lg:px-8">
      <header>
        <h1 className="text-3xl font-semibold text-white">Import &amp; export</h1>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-400">
          Bring your training and nutrition history into Saker, and take everything out again whenever you want.
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-2">
        <Source
          id="import-strength"
          eyebrow="Strength history"
          title="Hevy, Strong or FitNotes"
          actions={
            <>
              <Link href="/migrate" prefetch={false} className={linkClass}>Import a file</Link>
              <Link href="/migrate/hevy" prefetch={false} className={linkClass}>Hevy export steps</Link>
              <Link href="/migrate/strong" prefetch={false} className={linkClass}>Strong export steps</Link>
              <Link href="/migrate/fitnotes" prefetch={false} className={linkClass}>FitNotes export steps</Link>
            </>
          }
        >
          <p>Every workout, exercise and set from the app&apos;s CSV export. Importing the same file twice does not duplicate workouts.</p>
          <Imported counts={counts} which="strength" noun="workouts" />
        </Source>

        <Source
          id="import-nutrition"
          eyebrow="Nutrition history"
          title="MacroFactor, Cronometer or MyFitnessPal"
          actions={
            <>
              <Link href="/migrate" prefetch={false} className={linkClass}>Import a file</Link>
              <Link href="/migrate/macrofactor" prefetch={false} className={linkClass}>MacroFactor export steps</Link>
              <Link href="/migrate/cronometer" prefetch={false} className={linkClass}>Cronometer export steps</Link>
              <Link href="/migrate/myfitnesspal" prefetch={false} className={linkClass}>MyFitnessPal export steps</Link>
            </>
          }
        >
          <p>
            Your food log with calories and macros. Cronometer files also bring vitamins and minerals, and Cronometer and MyFitnessPal files
            bring your weigh-ins. MyFitnessPal exports one total per meal, not each food. Importing the same file twice adds nothing.
          </p>
          <Imported counts={counts} which="nutrition" noun="food entries" />
        </Source>

        <Source
          id="import-fit"
          eyebrow="Activity files"
          title="FIT files"
          actions={
            <Link href="/activities?import=fit" prefetch={false} className={linkClass}>Upload a FIT file</Link>
          }
        >
          <p>
            One activity at a time from Garmin, Zwift, Wahoo and other devices that save .fit files. Today the summary is kept (time, distance,
            heart rate, power); the second-by-second data is not stored yet.
          </p>
          <Imported counts={counts} which="fit" noun="activities" />
        </Source>

        <Source
          id="import-strava"
          eyebrow="Activity history"
          title="Strava"
          actions={<StravaImport buttonClass={linkClass} />}
        >
          <p>
            Every activity from Strava&apos;s bulk export: in Strava, open Settings, then My Account, then Download or Delete Your Account,
            and request your archive. Choose the ZIP Strava emails you (or the activities.csv inside it). It is read in your browser, and
            only activity summaries are sent: name, type, time, distance, heart rate, calories, elevation, gear name and the original file
            name.
          </p>
          <p className="text-zinc-400">
            Importing the same export twice adds nothing, and sessions already in Saker from your phone or a FIT file are left out.
          </p>
          <Imported counts={counts} which="strava" noun="activities" />
        </Source>

        <Source
          id="import-phone"
          eyebrow="From your phone"
          title="Health Connect and Apple Health"
          actions={<Link href="/get-app" prefetch={false} className={linkClass}>Get the app</Link>}
        >
          <p>
            The Saker app reads workouts, weight, sleep and heart rate from Health Connect on Android or Apple Health on iPhone, once you allow
            it in the app. This cannot be done from a browser.
          </p>
          <Imported counts={counts} which="phone" noun="activities" />
        </Source>
      </div>

      <Card id="export-all" eyebrow="Your data" title="Download everything">
        <div className="space-y-3 text-sm leading-6 text-zinc-300">
          <p>
            One ZIP file with your workouts, plans, activities with their charts and routes, food, weight, measurements, settings,
            progression, Passport and saved races, clubs, challenges, what you posted, and your photos. A table that could not be read is
            marked in the file, never left out silently. Untick photos to get only the data, as one JSON file.
          </p>
          <p className="text-zinc-400">
            Not included: who follows you, what others wrote on your posts, and sign-in and purchase records. Up to two downloads a minute.
          </p>
        </div>
        <div className="mt-4">
          <DataExportButton className={linkClass} />
        </div>
      </Card>
    </main>
  );
}
