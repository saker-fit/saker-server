"use client";

import { useEffect, useState, useTransition } from "react";
import { Globe2, Lock, RadioTower, UserCheck, Users } from "lucide-react";
import { useRouter } from "next/navigation";

import { updatePrivacySettingsAction } from "@/app/(platform)/actions";
import type { ActivityVisibility, PrivacyState } from "@/lib/app-hub/types";

const visibilityOptions: Array<{
  value: ActivityVisibility;
  label: string;
  Icon: typeof Lock;
}> = [
  { value: "private", label: "Private", Icon: Lock },
  { value: "friends", label: "Friends", Icon: Users },
  { value: "followers", label: "Followers", Icon: UserCheck },
  { value: "public", label: "Public", Icon: Globe2 },
];

export default function PrivacyVisibilityToggle({
  privacy,
}: {
  privacy: PrivacyState;
}) {
  const router = useRouter();
  const [localPrivacy, setLocalPrivacy] = useState(privacy);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    setLocalPrivacy(privacy);
  }, [privacy]);

  function persist(nextPrivacy: PrivacyState) {
    setLocalPrivacy(nextPrivacy);
    setError(null);

    startTransition(async () => {
      const result = await updatePrivacySettingsAction({
        activityVisibility: nextPrivacy.activityVisibility,
        arenaPresenceVisible: nextPrivacy.arenaPresenceVisible,
      });

      if (!result.ok) {
        setLocalPrivacy(privacy);
        setError(result.message);
        return;
      }

      router.refresh();
    });
  }

  return (
    <section
      className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.02))] p-4"
      aria-busy={isPending}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-xs uppercase text-zinc-500">Privacy</p>
          <h2 className="mt-1 text-xl font-semibold text-white">Visibility</h2>
          <p className="mt-2 text-sm leading-6 text-zinc-400">
            Activities are {localPrivacy.activityVisibility}; Arena presence is{" "}
            {localPrivacy.arenaPresenceVisible ? "visible" : "hidden"}.
          </p>
        </div>
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-emerald-300/20 bg-emerald-300/10 text-emerald-200">
          <Lock className="size-5" aria-hidden="true" />
        </span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-1 sm:grid-cols-4 rounded-lg border border-white/10 bg-black/25 p-1">
        {visibilityOptions.map(({ value, label, Icon }) => {
          const active = localPrivacy.activityVisibility === value;

          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              disabled={isPending}
              onClick={() =>
                persist({
                  ...localPrivacy,
                  activityVisibility: value,
                  source: "settings",
                })
              }
              className={[
                "inline-flex min-h-10 items-center justify-center gap-2 rounded-md px-2 text-sm font-semibold transition-colors disabled:cursor-wait disabled:opacity-70",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]",
                active
                  ? "bg-emerald-400/15 text-emerald-100 ring-1 ring-emerald-300/30"
                  : "text-zinc-400 hover:bg-white/10 hover:text-white",
              ].join(" ")}
            >
              <Icon className="size-4" aria-hidden="true" />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        aria-pressed={localPrivacy.arenaPresenceVisible}
        disabled={isPending}
        onClick={() =>
          persist({
            ...localPrivacy,
            arenaPresenceVisible: !localPrivacy.arenaPresenceVisible,
            source: "settings",
          })
        }
        className="mt-3 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.045] px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14] disabled:cursor-wait disabled:opacity-70"
      >
        <RadioTower className="size-4" aria-hidden="true" />
        {localPrivacy.arenaPresenceVisible ? "Arena presence on" : "Arena presence off"}
      </button>
      {isPending ? <span className="sr-only">Saving visibility settings</span> : null}
      {error ? (
        <p className="mt-3 text-sm text-red-200" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
