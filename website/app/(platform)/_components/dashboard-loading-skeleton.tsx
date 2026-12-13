function SkeletonBlock({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-white/[0.06] ${className}`} />;
}

function SkeletonMetric() {
  return (
    <div className="min-h-32 rounded-lg border border-white/10 bg-white/[0.04] p-4">
      <div className="flex items-center justify-between gap-3">
        <SkeletonBlock className="h-4 w-20" />
        <SkeletonBlock className="h-12 w-16" />
      </div>
      <SkeletonBlock className="mt-4 h-8 w-28" />
      <SkeletonBlock className="mt-2 h-3 w-20" />
    </div>
  );
}

export default function DashboardLoadingSkeleton() {
  return (
    <div
      className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px] 2xl:grid-cols-[minmax(0,1fr)_440px]"
      role="status"
      aria-label="Loading dashboard"
    >
      <div className="min-w-0 space-y-5">
        <section className="rounded-lg border border-white/10 bg-white/[0.03] p-5 sm:p-6">
          <div className="grid min-h-[300px] gap-5 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_360px]">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap gap-3">
                <SkeletonBlock className="h-7 w-28" />
                <SkeletonBlock className="h-7 w-24" />
                <SkeletonBlock className="h-7 w-20" />
              </div>
              <SkeletonBlock className="mt-7 h-16 w-full max-w-xl" />
              <SkeletonBlock className="mt-4 h-5 w-full max-w-2xl" />
              <SkeletonBlock className="mt-2 h-5 w-2/3 max-w-lg" />
              <div className="mt-16 flex items-end justify-between gap-3 border-t border-white/10 pt-4">
                <SkeletonBlock className="h-8 w-36" />
                <SkeletonBlock className="h-12 w-40" />
              </div>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <SkeletonBlock className="h-5 w-28" />
              <div className="mt-3 grid gap-2">
                <SkeletonBlock className="h-20 w-full" />
                <SkeletonBlock className="h-20 w-full" />
                <SkeletonBlock className="h-20 w-full" />
              </div>
            </div>
          </div>
        </section>

        <section className="space-y-3">
          <div>
            <SkeletonBlock className="h-3 w-24" />
            <SkeletonBlock className="mt-2 h-6 w-44" />
          </div>
          <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-4">
            <SkeletonMetric />
            <SkeletonMetric />
            <SkeletonMetric />
            <SkeletonMetric />
          </div>
          <SkeletonBlock className="h-28 w-full" />
        </section>

        <section className="space-y-3">
          <div>
            <SkeletonBlock className="h-3 w-24" />
            <SkeletonBlock className="mt-2 h-6 w-40" />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <SkeletonBlock className="h-14" />
            <SkeletonBlock className="h-14" />
            <SkeletonBlock className="h-14" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            <SkeletonBlock className="h-40" />
            <SkeletonBlock className="h-40" />
            <SkeletonBlock className="h-40" />
          </div>
        </section>
      </div>

      <aside className="space-y-4">
        <SkeletonBlock className="h-60" />
        <SkeletonBlock className="h-80" />
        <SkeletonBlock className="h-48" />
      </aside>
      <span className="sr-only">Loading dashboard data</span>
    </div>
  );
}
