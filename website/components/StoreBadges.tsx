import { GET_APP_PATH, appDownloadLinks, hasAnyDownload } from '@/lib/app-download';

const linkClass = 'transition-transform duration-300 hover:-translate-y-0.5 hover:opacity-90';

/**
 * Store badges for the marketing pages. A badge shows only for a store that
 * has a configured listing; with none, it says the app is in early access
 * instead of showing badges that lead nowhere.
 */
export default function StoreBadges({ centered = false }: { centered?: boolean }) {
  const links = appDownloadLinks();

  if (!hasAnyDownload(links)) {
    return (
      <p className={`max-w-xl text-sm leading-7 text-slate-300 ${centered ? 'mx-auto text-center' : ''}`}>
        The Saker app is in early access and coming soon to the App Store for iPhone, then to Google
        Play for Android. You can plan on the web today.
      </p>
    );
  }

  return (
    <div className={`flex flex-col gap-3 sm:flex-row sm:items-center ${centered ? 'items-center sm:justify-center' : ''}`}>
      {links.appStoreUrl ? (
        <a href={GET_APP_PATH} className={linkClass}>
          <img src="/media/app-store-edit.svg" alt="Download Saker on the App Store" className="h-14 w-auto" />
        </a>
      ) : null}
      {links.playStoreUrl ? (
        <a href={GET_APP_PATH} className={linkClass}>
          <img src="/media/google-play-badge-edit.svg" alt="Get Saker on Google Play" className="h-14 w-auto" />
        </a>
      ) : links.androidApk ? (
        <a
          href={GET_APP_PATH}
          className={`${linkClass} inline-flex h-14 items-center rounded-xl border border-white/20 px-5 text-sm font-semibold text-white`}
        >
          Download for Android
        </a>
      ) : null}
    </div>
  );
}
