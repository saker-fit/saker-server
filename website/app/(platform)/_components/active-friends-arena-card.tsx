import { RadioTower, ShieldCheck } from "lucide-react";
import Link from "next/link";

import type { FriendPresence, PrivacyState } from "@/lib/app-hub/types";

function formatArenaMode(mode: FriendPresence["arenaMode"]) {
  return mode.replace("_", " ");
}

function formatPresenceMeta(friend: FriendPresence) {
  const mode = formatArenaMode(friend.arenaMode);

  return friend.roomName ? `${mode} in ${friend.roomName}` : mode;
}

export default function ActiveFriendsArenaCard({
  friends,
  privacy,
}: {
  friends: FriendPresence[];
  privacy: PrivacyState;
}) {
  const hasVisibleFriends = privacy.arenaPresenceVisible && friends.length > 0;
  const visibleFriends = friends.slice(0, 3);

  return (
    <section className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.04),rgba(255,255,255,0.018))] p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <RadioTower className="size-4 text-blue-300" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-white">Arena presence</h2>
        </div>
        <span
          className={[
            "rounded-md px-2 py-1 text-xs font-semibold",
            privacy.arenaPresenceVisible
              ? "bg-blue-300/10 text-blue-100"
              : "bg-emerald-300/10 text-emerald-100",
          ].join(" ")}
        >
          {privacy.arenaPresenceVisible ? "Visible" : "Hidden"}
        </span>
      </div>
      {hasVisibleFriends ? (
        <div className="mt-3 space-y-2">
          {visibleFriends.map((friend) => (
            <div
              key={friend.userId}
              className="rounded-md border border-white/10 bg-black/20 p-2.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">{friend.displayName}</p>
                  <p className="mt-1 text-xs capitalize text-zinc-500">
                    {formatPresenceMeta(friend)}
                  </p>
                </div>
                <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-300 shadow-[0_0_12px_rgba(110,231,183,0.75)]" />
              </div>
              {friend.joinHref ? (
                <Link
                  href={friend.joinHref}
                  prefetch={false}
                  className="mt-2 inline-flex min-h-8 w-full items-center justify-center rounded-md border border-white/10 bg-white/[0.04] px-3 text-xs font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
                >
                  Join
                </Link>
              ) : null}
            </div>
          ))}
          {friends.length > visibleFriends.length ? (
            <p className="text-xs text-zinc-500">
              +{friends.length - visibleFriends.length} more active
            </p>
          ) : null}
        </div>
      ) : (
        <div className="mt-3 rounded-md border border-emerald-400/20 bg-emerald-400/10 p-3">
          <div className="flex gap-2 text-sm font-medium text-emerald-100">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {privacy.arenaPresenceVisible ? "No active friends" : "Private by default"}
          </div>
          <p className="mt-2 text-xs leading-5 text-emerald-100/75">
            {privacy.arenaPresenceVisible
              ? "Presence sharing is enabled. No approved friend presence is live yet."
              : "Friend activity and Arena presence stay hidden."}
          </p>
        </div>
      )}
    </section>
  );
}
