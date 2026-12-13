import { Bike, Dumbbell, Footprints, Medal, Percent } from "lucide-react";

import type { ProgressSnapshot } from "@/lib/app-hub/types";

function formatMetricValue(value: number | null, suffix = "") {
  if (value == null) {
    return {
      display: "--",
      caption: "No data",
      empty: true,
    };
  }

  return {
    display: new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(value),
    caption: suffix,
    empty: false,
  };
}

function TrendBars({
  values = [],
  tone,
}: {
  values?: number[];
  tone: string;
}) {
  const maximum=Math.max(0,...values);

  return (
    <svg viewBox="0 0 58 48" className="h-12 w-14" aria-hidden="true">
      {values.map((value,index)=>{const height=maximum>0?value/maximum*44:0;
        return <rect key={index} x={index*8+1} y={48-height} width={5} height={height} rx={2} className={tone.replace('bg-','fill-')} />;
      })}
    </svg>
  );
}

function ComplianceRing({ percent }: { percent: number | null }) {
  const normalizedPercent = Math.max(0, Math.min(100, percent ?? 0));
  const circumference=2*Math.PI*24;

  return (
    <svg viewBox="0 0 56 56" className="size-14 shrink-0" aria-hidden="true">
      <circle cx={28} cy={28} r={24} fill="none" stroke="white" strokeOpacity={0.08} strokeWidth={7}/>
      <circle cx={28} cy={28} r={24} fill="none" stroke="#60a5fa" strokeWidth={7}
        strokeDasharray={`${circumference*normalizedPercent/100} ${circumference}`} transform="rotate(-90 28 28)"/>
    </svg>
  );
}

export default function ProgressionSnapshot({ snapshot }: { snapshot: ProgressSnapshot }) {
  const metricDistance=snapshot.distanceUnit ? snapshot.distanceUnit==='km' : snapshot.unitSystem==='metric';
  const metricWeight=snapshot.weightUnit ? snapshot.weightUnit==='kg' : snapshot.unitSystem==='metric';
  const hasProgress =
    snapshot.cyclingMilesWeek != null ||
    snapshot.runningMilesWeek != null ||
    snapshot.strengthTonnageWeek != null ||
    snapshot.weeklyCompliancePercent != null ||
    snapshot.recentPrs.length > 0;
  const metrics = [
    {
      label: "Cycling",
      value: formatMetricValue(snapshot.cyclingMilesWeek==null?null:snapshot.cyclingMilesWeek*(metricDistance?1.609344:1), metricDistance?"km this week":"mi this week"),
      daily:snapshot.cyclingDaily,
      icon: Bike,
      iconTone: "text-blue-300",
      barTone: "bg-blue-300/75",
    },
    {
      label: "Running",
      value: formatMetricValue(snapshot.runningMilesWeek==null?null:snapshot.runningMilesWeek*(metricDistance?1.609344:1), metricDistance?"km this week":"mi this week"),
      daily:snapshot.runningDaily,
      icon: Footprints,
      iconTone: "text-teal-300",
      barTone: "bg-teal-300/75",
    },
    {
      label: "Strength",
      value: formatMetricValue(snapshot.strengthTonnageWeek==null?null:snapshot.strengthTonnageWeek/(metricWeight?2.20462:1), metricWeight?"kg lifted":"lb lifted"),
      daily:snapshot.strengthDaily,
      icon: Dumbbell,
      iconTone: "text-amber-300",
      barTone: "bg-amber-300/75",
    },
    {
      label: "Compliance",
      value:
        snapshot.weeklyCompliancePercent == null
          ? {
              display: "--",
              caption: "No data",
              empty: true,
            }
          : {
              display: `${snapshot.weeklyCompliancePercent}%`,
              caption: "On plan",
              empty: false,
            },
      icon: Percent,
      iconTone: "text-violet-300",
      barTone: "bg-blue-300/75",
    },
  ];
  return (
    <section className="space-y-3">
      <div>
        <p className="text-xs uppercase text-zinc-500">This week</p>
        <h2 className="mt-1 text-xl font-semibold text-white">Training snapshot</h2>
      </div>

      {!hasProgress ? (
        <div className="rounded-lg border border-dashed border-white/15 bg-white/[0.03] p-4 text-sm leading-6 text-zinc-400">
          Complete your first ride, run, or Builder session to unlock weekly mileage,
          lifting volume, and compliance trends.
        </div>
      ) : null}

      <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-4">
        {metrics.map((metric) => {
          const Icon = metric.icon;
          const isCompliance = metric.label === "Compliance";

          return (
            <div
              key={metric.label}
              className="relative min-h-32 overflow-hidden rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.055),rgba(255,255,255,0.025))] p-4"
            >
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent"
                aria-hidden="true"
              />
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Icon className={`size-4 ${metric.iconTone}`} aria-hidden="true" />
                    <p className="text-sm font-medium text-zinc-300">{metric.label}</p>
                  </div>
                  <p className="mt-4 break-words text-3xl font-semibold text-white">
                    {metric.value.display}
                  </p>
                  <p className="mt-1 text-xs font-medium text-zinc-500">
                    {metric.value.caption}
                  </p>
                </div>
                {isCompliance ? (
                  <ComplianceRing percent={snapshot.weeklyCompliancePercent} />
                ) : (
                  <TrendBars values={metric.daily} tone={metric.barTone} />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {snapshot.recentPrs.length > 0 ? (
      <div className="rounded-lg border border-white/10 bg-[linear-gradient(135deg,rgba(251,191,36,0.08),rgba(255,255,255,0.025))] p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Medal className="size-4 text-amber-300" aria-hidden="true" />
            Best in the last 30 days
          </div>
          <span className="rounded-md border border-white/10 bg-black/15 px-2 py-1 text-xs text-zinc-500">
            {snapshot.recentPrs.length}
          </span>
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {snapshot.recentPrs.length > 0 ? (
            snapshot.recentPrs.map((pr) => (
              <div
                key={pr.id}
                className="rounded-lg border border-white/10 bg-black/20 p-3"
              >
                <p className="truncate text-sm text-zinc-400">{pr.label}</p>
                <p className="mt-1 break-words text-lg font-semibold text-white">{pr.value}</p>
              </div>
            ))
          ) : null}
        </div>
      </div>
      ) : null}
    </section>
  );
}
