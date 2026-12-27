import ActivitySidebar from "@/app/(platform)/_components/activity-sidebar";
import ProgressionSnapshot from "@/app/(platform)/_components/progression-snapshot";
import QuickLaunchCarousel from "@/app/(platform)/_components/quick-launch-carousel";
import UpNextHero from "@/app/(platform)/_components/up-next-hero";
import type { AppHubDashboardData } from "@/lib/app-hub/types";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";

export default function DashboardPage({ data }: { data: AppHubDashboardData }) {
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px] 2xl:grid-cols-[minmax(0,1fr)_440px]">
      <div className="min-w-0 space-y-5">
        {data.sourceStatus && Object.values(data.sourceStatus).includes('error') ?
          <p role="alert" className="rounded-lg border border-amber-300/20 bg-amber-300/10 p-4 text-sm text-amber-100">
            Some dashboard data is unavailable. Values may be incomplete. <a href="/dashboard" className="underline">Reload data</a>
          </p> : null}
        <UpNextHero
          objective={data.plannerObjective}
          objectives={data.plannerObjectives}
          plannerPreview={data.plannerPreview}
        />
        <ProgressionSnapshot snapshot={data.progressSnapshot} />
        {/* Quick Launch is Free Ride / Free Run into Arena plus cardio
            suggestions; Builder is already in the nav and Up Next hero. */}
        {isArenaEnabled() ? (
          <QuickLaunchCarousel
            actions={data.quickLaunchActions}
            suggestions={data.suggestedWorkouts}
          />
        ) : null}
      </div>
      <ActivitySidebar
        activities={data.recentActivities}
        timeZone={data.timeZone}
        friendPresence={data.friendPresence}
        privacy={data.privacy}
      />
    </div>
  );
}
