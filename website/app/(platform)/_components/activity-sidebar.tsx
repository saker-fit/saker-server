import Link from "next/link";
import { Activity, Bike, Dumbbell, Footprints, ShieldCheck, Sparkles } from "lucide-react";

import ActiveFriendsArenaCard from "@/app/(platform)/_components/active-friends-arena-card";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import type {
  FriendPresence,
  PrivacyState,
  RecentActivity,
  WorkoutModality,
} from "@/lib/app-hub/types";

function formatActivityMeta(activity: RecentActivity) {
  const parts = [
    activity.durationMinutes ? `${activity.durationMinutes} min` : null,
    activity.distanceMeters ? `${(activity.distanceMeters / 1609.344).toFixed(1)} mi` : null,
  ].filter(Boolean);

  return parts.length > 0 ? parts.join(" - ") : "Details syncing";
}

function formatVisibilityLabel(privacy: PrivacyState) {
  if (privacy.activityVisibility === "public") return "Public";
  if (privacy.activityVisibility === "followers") return "Followers";
  if (privacy.activityVisibility === "friends") return "Friends";
  return "Private";
}

function formatTime(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(new Date(value));
}

function modalityIcon(modality: WorkoutModality) {
  if (modality === "bike") return Bike;
  if (modality === "strength") return Dumbbell;
  if (modality === "run") return Footprints;
  return Sparkles;
}

function modalityTone(modality: WorkoutModality) {
  if (modality === "bike") return "text-blue-300 bg-blue-300/10";
  if (modality === "run") return "text-teal-300 bg-teal-300/10";
  if (modality === "strength") return "text-amber-300 bg-amber-300/10";
  return "text-zinc-300 bg-white/[0.06]";
}

function PrivacyStatusCard({ privacy }: { privacy: PrivacyState }) {
  const arenaEnabled = isArenaEnabled();
  return (
    <section className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.04),rgba(255,255,255,0.018))] p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-emerald-300" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-white">Privacy</h2>
          </div>
          <div className={`mt-3 grid ${arenaEnabled ? "grid-cols-2" : "grid-cols-1"} gap-2 text-xs`}>
            <div className="rounded-md border border-white/10 bg-black/20 px-2.5 py-2">
              <p className="uppercase text-zinc-500">Privacy</p>
              <p className="mt-1 font-semibold text-zinc-100">
                {formatVisibilityLabel(privacy)}
              </p>
            </div>
            {arenaEnabled ? (
              <div className="rounded-md border border-white/10 bg-black/20 px-2.5 py-2">
                <p className="uppercase text-zinc-500">Arena presence</p>
                <p className="mt-1 font-semibold text-zinc-100">
                  {privacy.arenaPresenceVisible ? "On" : "Off"}
                </p>
              </div>
            ) : null}
          </div>
        </div>
        <Link
          href="/settings#privacy"
          prefetch={false}
          className="shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
        >
          Manage
        </Link>
      </div>
    </section>
  );
}

export default function ActivitySidebar({
  activities,
  timeZone,
  friendPresence,
  privacy,
}: {
  activities: RecentActivity[];
  timeZone: string;
  friendPresence: FriendPresence[];
  privacy: PrivacyState;
}) {
  const arenaEnabled = isArenaEnabled();
  return (
    <aside className="space-y-4 xl:sticky xl:top-24 xl:self-start">
      <PrivacyStatusCard privacy={privacy} />
      <section className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.02))] p-4">
        <div className="flex items-end justify-between gap-3">
          <div>
            <p className="text-xs uppercase text-zinc-500">Activity</p>
            <h2 className="mt-1 text-xl font-semibold text-white">Recent work</h2>
          </div>
          <span className="rounded-md border border-emerald-300/15 bg-emerald-500/10 px-2 py-1 text-xs font-semibold text-emerald-200">
            {formatVisibilityLabel(privacy)}
          </span>
        </div>

        <div className="mt-4 space-y-3">
          {activities.length > 0 ? (
            activities.map((activity) => {
              const Icon = modalityIcon(activity.modality);

              return (
                <article
                  key={activity.id}
                  className="rounded-lg border border-white/10 bg-black/20 p-3"
                >
                  <div className="flex items-start gap-3">
                    <span
                      className={`mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg ${modalityTone(activity.modality)}`}
                    >
                      <Icon className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-semibold text-white">
                            {activity.title}
                          </h3>
                          <p className="mt-1 text-xs text-zinc-500">
                            {formatTime(activity.completedAt, timeZone)}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-md border border-white/10 px-2 py-1 text-xs capitalize text-zinc-400">
                          {activity.visibility}
                        </span>
                      </div>
                      <p className="mt-3 text-sm text-zinc-400">
                        {formatActivityMeta(activity)}
                      </p>
                    </div>
                  </div>
                </article>
              );
            })
          ) : (
            <div className="min-h-32 rounded-lg border border-dashed border-white/15 bg-black/20 p-4">
              <div className="flex items-center gap-2 text-sm font-medium text-white">
                <Activity className="size-4 text-blue-300" aria-hidden="true" />
                No recent work
              </div>
              <p className="mt-2 text-sm leading-6 text-zinc-500">
                {arenaEnabled
                  ? "Complete your first Arena ride or Builder session to unlock recent work."
                  : "Complete your first ride, run, or Builder session to unlock recent work."}
              </p>
            </div>
          )}
        </div>
      </section>
      {arenaEnabled ? (
        <ActiveFriendsArenaCard friends={friendPresence} privacy={privacy} />
      ) : null}
    </aside>
  );
}
