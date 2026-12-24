import Link from "next/link";

import PublicPage from "@/components/public/PublicPage";
import { appDownloadLinks, hasAnyDownload } from "@/lib/app-download";
import { CHANGELOG } from "@/lib/changelog";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

export const metadata = publicPageMetadata({
  path: "/changelog",
  title: "Changelog",
  description: "What's new in the Saker app, the website and the Saker Community Server.",
});

const linkClass = "font-medium text-white underline underline-offset-4 hover:text-primary";

export default function ChangelogPage() {
  return (
    <PublicPage title="Changelog" intro="What's new in the app, on the website and in the server you can run yourself." path="/changelog" narrow>
      {hasAnyDownload(appDownloadLinks()) ? null : (
        <p className="mb-10 text-sm leading-6 text-slate-400">The app is in early access. App changes listed here are in its latest builds.</p>
      )}
      <div className="space-y-14">
        {CHANGELOG.map((entry) => (
          <section key={entry.month}>
            <h2 className="text-2xl font-semibold text-white">
              <time dateTime={entry.month}>
                {new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${entry.month}-01T00:00:00Z`))}
              </time>
            </h2>
            {entry.areas.map((group) => (
              <div key={group.area} className="mt-6 grid gap-x-6 gap-y-2 border-t border-white/5 pt-5 sm:grid-cols-[6rem_minmax(0,1fr)]">
                <h3 className="font-semibold text-slate-200">{group.area}</h3>
                <ul className="list-disc space-y-2 pl-5 leading-7 text-slate-300 marker:text-slate-500">
                  {group.changes.map((change) => <li key={change}>{change}</li>)}
                </ul>
              </div>
            ))}
          </section>
        ))}
      </div>
      <p className="mt-12 border-t border-border-dark pt-6 text-slate-300">
        Every server release is on <a href="https://github.com/saker-fit/saker-server" className={linkClass}>GitHub</a>. Missing something?{" "}
        <Link href="/support" className={linkClass}>Tell us</Link>.
      </p>
    </PublicPage>
  );
}
