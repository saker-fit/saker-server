import { setAiPausedAction } from "@/app/ops/actions";
import TodayView, { type TodayData } from "@/app/ops/_components/today-view";
import { requireAdminPage } from "@/lib/auth/admin";
import { getAttentionCounts, loadAdminOverview, loadPulse, loadQuietChecks } from "@/lib/admin/overview";
import { getSupabaseUrl } from "@/lib/supabase/env";

export const metadata = { title: "Today" };
export const dynamic = "force-dynamic";

function supabaseDashboardUrl(): string {
  try {
    const ref = new URL(getSupabaseUrl()).hostname.split(".")[0];
    return /^[a-z0-9]{10,40}$/.test(ref) ? `https://supabase.com/dashboard/project/${ref}` : "https://supabase.com/dashboard";
  } catch {
    return "https://supabase.com/dashboard";
  }
}

/** The places outside saker.fit where Saker is run, one click each. */
function consoles(): TodayData["consoles"] {
  return [
    { label: "Supabase", href: supabaseDashboardUrl(), what: "Database, sign-in, Edge Functions, logs" },
    { label: "App Store Connect", href: "https://appstoreconnect.apple.com/apps", what: "iPhone builds, review, ratings" },
    { label: "Google Play Console", href: "https://play.google.com/console", what: "Android releases and reviews" },
    { label: "RevenueCat", href: "https://app.revenuecat.com", what: "Saker Pro subscriptions and revenue" },
    { label: "Vercel", href: "https://vercel.com/dashboard", what: "This website: deploys and logs" },
    { label: "Render", href: "https://dashboard.render.com", what: "Saker API: deploys and logs" },
    { label: "Cloudflare", href: "https://dash.cloudflare.com", what: "Medal images (R2) and the medal Worker" },
    { label: "Codemagic", href: "https://codemagic.io/apps", what: "iPhone and Android build runs" },
  ];
}

export default async function AdminTodayPage() {
  await requireAdminPage("/ops");
  const now = new Date();
  const [counts, checks, pulse, overview] = await Promise.all([
    getAttentionCounts(),
    loadQuietChecks(now).catch(() => []),
    loadPulse(now),
    loadAdminOverview(),
  ]);

  const data: TodayData = {
    now: now.toISOString(),
    attention: [
      { key: "reports", count: counts.reports, one: "report to review", many: "reports to review", href: "/ops/reports", action: "Someone reported a post, comment or account. Decide within a day." },
      { key: "races", count: counts.races, one: "race to approve", many: "races to approve", href: "/ops/races", action: "People added races that are not in the catalog yet. Approve, reject or merge them." },
      { key: "foodFlags", count: counts.foodFlags, one: "food flagged as wrong", many: "foods flagged as wrong", href: "/ops/flagged-foods", action: "Check the label, fix the numbers or ignore the flag." },
      { key: "submittedFoods", count: counts.submittedFoods, one: "submitted food to approve", many: "submitted foods to approve", href: "/ops/submitted-foods", action: "Someone typed in a food for everyone. Compare it with the label, then approve or decline." },
      { key: "medals", count: counts.medals, one: "medal waiting", many: "medals waiting", href: "/ops/medals", action: "Run the medal worker on your PC, or regenerate the ones that failed." },
    ],
    checks,
    pulse,
    overview,
    consoles: consoles(),
  };

  return <TodayView data={data} setAiPaused={setAiPausedAction} />;
}
