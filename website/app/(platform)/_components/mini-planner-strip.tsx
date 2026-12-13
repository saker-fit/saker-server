import Link from "next/link";

import type { PlannerPreview, PlannerPreviewBucket } from "@/lib/app-hub/types";

function statusText(bucket: PlannerPreviewBucket) {
  if (bucket.status === "completed") return "Complete";
  if (bucket.status === "empty") return "None";
  return bucket.count === 1 ? "1 session" : `${bucket.count} sessions`;
}

function PlannerPreviewTile({ bucket }: { bucket: PlannerPreviewBucket }) {
  const content = (
    <div className="min-w-0 rounded-lg border border-white/10 bg-white/[0.035] p-4 transition-colors hover:bg-white/[0.06]">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-normal text-zinc-500">
          {bucket.label}
        </p>
        <span className="shrink-0 rounded-md border border-white/10 bg-black/15 px-2 py-1 text-xs text-zinc-300">
          {statusText(bucket)}
        </span>
      </div>
      <p className="mt-3 truncate text-sm font-semibold text-white">{bucket.title}</p>
    </div>
  );

  if (!bucket.href) {
    return content;
  }

  return (
    <Link
      href={bucket.href}
      prefetch={false}
      className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
    >
      {content}
    </Link>
  );
}

export default function MiniPlannerStrip({ preview }: { preview?: PlannerPreview }) {
  if (!preview) return null;

  const buckets = [preview.today, preview.tomorrow, preview.thisWeek];

  return (
    <section aria-label="Planner preview" className="grid gap-3 sm:grid-cols-3">
      {buckets.map((bucket) => (
        <PlannerPreviewTile key={bucket.label} bucket={bucket} />
      ))}
    </section>
  );
}
