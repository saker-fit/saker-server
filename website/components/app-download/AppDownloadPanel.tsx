import {
  ANDROID_APK_PATH,
  ANDROID_MIN_VERSION,
  GET_APP_PATH,
  hasAndroidDownload,
  hasAnyDownload,
  type AppDownloadLinks,
  type AppPlatform,
} from "@/lib/app-download";
import { qrCodeGeometry } from "@/lib/qr-code";
import { getSiteUrl } from "@/lib/site-url";

const badgeClass = "h-12 w-auto";

function StoreBadge({ href, src, alt, comingSoon }: { href: string | null; src: string; alt: string; comingSoon?: boolean }) {
  const image = <img src={src} alt={alt} className={badgeClass} />;
  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className="transition-opacity hover:opacity-90">
        {image}
      </a>
    );
  }
  return comingSoon ? (
    <span className="relative inline-block opacity-40" aria-label={`${alt} (coming soon)`}>
      {image}
    </span>
  ) : null;
}

/**
 * The Android APK from saker.fit, while Saker is not on Google Play. With
 * [details] it also shows the version, the checksum and the install steps.
 */
export function AndroidApkDownload({ links, details = false }: { links: AppDownloadLinks; details?: boolean }) {
  const apk = links.androidApk;
  if (!apk || links.playStoreUrl) return null;
  return (
    <div className="space-y-3">
      <a
        href={ANDROID_APK_PATH}
        className="inline-flex items-center justify-center rounded-xl border border-builder-border bg-builder-bg px-4 py-3 text-sm font-semibold text-builder-text transition-opacity hover:opacity-90"
      >
        Download for Android (APK){apk.version ? ` · ${apk.version}` : ""}
      </a>
      <p className="text-xs leading-5 text-builder-muted">
        Saker is not on Google Play yet, so Android installs it from saker.fit. Android asks you to allow installs from
        your browser the first time. Needs {ANDROID_MIN_VERSION} or newer{apk.sizeMb ? `; about ${apk.sizeMb} MB` : ""}.
      </p>
      {details ? (
        <div className="space-y-2 text-xs leading-5 text-builder-muted">
          <ol className="list-decimal space-y-1 pl-5">
            <li>Tap the button on your Android phone and open the downloaded file.</li>
            <li>If Android asks, allow installs from your browser, then go back and tap Install.</li>
            <li>To update, download the newest version here and install it over the old one. Your data stays.</li>
          </ol>
          {apk.sha256 ? (
            <p className="break-all">
              SHA-256 of the file: <code>{apk.sha256}</code>
            </p>
          ) : null}
          <p>
            Trouble installing? See <a href="/support" className="underline">Support</a>.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Get the Saker mobile app: a QR code on larger screens (it opens
 * saker.fit/get-app, which sends each phone to its store), store badges, and
 * the Android APK while Saker is not on Google Play. Until anything is
 * configured the badges show as "coming soon".
 */
export default function AppDownloadPanel({
  links,
  platform,
  showQr = true,
  apkDetails = false,
}: {
  links: AppDownloadLinks;
  platform: AppPlatform;
  showQr?: boolean;
  apkDetails?: boolean;
}) {
  const available = hasAnyDownload(links);
  const showIos = platform !== "android";
  const showAndroid = platform !== "ios";
  const getAppUrl = `${getSiteUrl()}${GET_APP_PATH}`;
  const qr = showQr && available && platform === "other" ? qrCodeGeometry(getAppUrl) : null;

  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
      {qr ? (
        <div className="hidden shrink-0 flex-col items-center gap-2 sm:flex">
          <svg
            viewBox={`0 0 ${qr.size} ${qr.size}`}
            shapeRendering="crispEdges"
            role="img"
            aria-label="QR code to get the Saker app"
            className="size-32 rounded-xl"
          >
            <rect width={qr.size} height={qr.size} fill="#ffffff" />
            <path d={qr.path} fill="#000000" />
          </svg>
          <span className="text-xs text-builder-muted">Scan with your phone</span>
        </div>
      ) : null}
      <div className="space-y-3">
        <p className="text-sm leading-6 text-builder-muted">
          {!available
            ? "The Saker app is in early access and coming soon to the App Store for iPhone, then to Google Play for Android. Your account works there as soon as it's out."
            : platform === "android" && !hasAndroidDownload(links)
              ? "Saker is on the App Store for iPhone now. The Android app is coming to Google Play later; until then, use Saker on the web with this account."
              : "Track workouts, sync health data and get rest-timer alerts on your phone. Sign in with this account."}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {showIos ? (
            <StoreBadge href={links.appStoreUrl} src="/media/app-store-edit.svg" alt="Download Saker on the App Store" comingSoon={!available} />
          ) : null}
          {showAndroid && !links.androidApk ? (
            <StoreBadge href={links.playStoreUrl} src="/media/google-play-badge-edit.svg" alt="Get Saker on Google Play" comingSoon={!links.playStoreUrl} />
          ) : null}
          {showAndroid && links.androidApk && links.playStoreUrl ? (
            <StoreBadge href={links.playStoreUrl} src="/media/google-play-badge-edit.svg" alt="Get Saker on Google Play" />
          ) : null}
        </div>
        {showAndroid ? <AndroidApkDownload links={links} details={apkDetails} /> : null}
      </div>
    </div>
  );
}
