import Link from "next/link";

import {
  Card,
  Empty,
  RangeNav,
  Tile,
  formatDayKey as shortDate,
  formatNumber as number,
  formatSigned as signed,
} from "@/app/(platform)/_components/analysis-ui";
import WeightLog from "@/app/(platform)/body/_components/weight-log";
import TimeSeriesChart, { type ChartSeries } from "@/components/charts/TimeSeriesChart";
import type { BodyPageData, SectionState } from "@/lib/body/body-data";
import { BODY_RANGES, type BodyRange, type RecentVsBaseline } from "@/lib/body/model";

const RANGE_LABELS: Record<BodyRange, string> = { 30: "30 days", 90: "90 days", 364: "12 months" };

function versusBaseline(stat: RecentVsBaseline, unit: string, decimals: number): string | null {
  if (stat.recent === null) return "No data in the last 7 days";
  if (stat.delta === null) return "Last 7 days";
  const rounded = Number(stat.delta.toFixed(decimals));
  if (rounded === 0) return "Last 7 days · about the same as your earlier average";
  return `Last 7 days · ${signed(rounded, decimals)} ${unit} vs your earlier average`;
}

function unavailable(state: SectionState | "off") {
  return state === "unavailable" ? <Empty>This could not be loaded just now. Nothing is lost; try again in a few minutes.</Empty> : null;
}

/** A share of a target as a bar, drawn in SVG because the CSP drops inline styles. */
function Meter({ label, average, target }: { label: string; average: number | null; target: number | null }) {
  const share = average !== null && target ? Math.min(100, Math.max(0, (average / target) * 100)) : null;
  return (
    <div className="grid grid-cols-[5rem_1fr] items-center gap-x-3 gap-y-1 sm:grid-cols-[5rem_1fr_11rem]">
      <p className="text-sm text-zinc-300">{label}</p>
      {share !== null ? (
        <svg
          viewBox="0 0 100 8"
          preserveAspectRatio="none"
          role="img"
          aria-label={`${label}: ${number(average)} g a day on average, ${Math.round((average as number / (target as number)) * 100)}% of the ${number(target)} g target`}
          className="h-2 w-full overflow-hidden rounded-full text-viz-1"
        >
          <rect width="100" height="8" fill="currentColor" opacity="0.22" />
          <rect width={share} height="8" fill="currentColor" />
        </svg>
      ) : (
        <span aria-hidden="true" />
      )}
      <p className="col-span-2 text-xs text-zinc-400 sm:col-span-1 sm:text-right">
        <span className="font-semibold text-zinc-100">{number(average)} g</span>
        {target ? ` of ${number(target)} g` : average !== null ? " a day" : ""}
      </p>
    </div>
  );
}

export default function BodyPage({ data }: { data: BodyPageData }) {
  const { weight, energy, recovery, labels, bucket, weightUnit } = data;
  const per = bucket === "week" ? "Weekly averages" : "Daily values";

  const weightSeries: ChartSeries[] = [
    { key: "trend", label: "Trend", kind: "line", tone: "primary", values: weight.trend },
    { key: "measured", label: "Weigh-ins", kind: "dots", tone: "muted", values: weight.measured },
  ].filter((series) => series.values.some((value) => value !== null)) as ChartSeries[];

  const energySeries: ChartSeries[] = [
    { key: "intake", label: "Intake", kind: "column", tone: "primary", values: energy.intake },
    { key: "expenditure", label: "Expenditure", kind: "line", tone: "secondary", values: energy.expenditure },
    { key: "target", label: "Current target", kind: "line", tone: "tertiary", values: energy.target },
  ].filter((series) => series.values.some((value) => value !== null)) as ChartSeries[];

  const single = (key: string, label: string, kind: ChartSeries["kind"], values: Array<number | null>): ChartSeries[] => [
    { key, label, kind, tone: "primary", values },
  ];

  return (
    <main className="mx-auto w-full max-w-[1480px] px-4 py-5 sm:px-6 lg:px-8">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">Body</p>
        <h1 className="mt-1 text-2xl font-semibold text-white">Weight, energy and recovery</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">
          What you logged in the Saker app and what your phone’s health data recorded, on one timeline.
        </p>
      </header>

      <RangeNav ranges={BODY_RANGES} current={data.range} labels={RANGE_LABELS} hrefFor={(range) => `/body?range=${range}`} />

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <Tile
          label={weight.latestIsTrend ? "Trend weight" : "Weight"}
          value={number(weight.latest, 1)}
          unit={weightUnit}
          detail={weight.change !== null ? `${signed(weight.change, 1)} ${weightUnit} over ${RANGE_LABELS[data.range]}` : null}
        />
        <Tile
          label="Average intake"
          value={energy.state === "off" ? "–" : number(energy.averageIntake)}
          unit="kcal a day"
          detail={energy.state === "off" ? "Food logging is turned off" : `Logged on ${energy.loggedDays} of ${energy.totalDays} days`}
        />
        <Tile
          label="Expenditure"
          value={energy.latestExpenditure ? number(energy.latestExpenditure.kcal) : "–"}
          unit="kcal a day"
          detail={
            energy.latestExpenditure
              ? `As of ${shortDate(energy.latestExpenditure.asOf)}${energy.latestExpenditure.confidence ? ` · ${energy.latestExpenditure.confidence} confidence` : ""}`
              : "Calculated in the app once there is enough data"
          }
        />
        <Tile label="Sleep" value={number(recovery.sleep.recent, 1)} unit="h a night" detail={versusBaseline(recovery.sleep, "h", 1)} />
        <Tile label="Resting heart rate" value={number(recovery.resting.recent)} unit="bpm" detail={versusBaseline(recovery.resting, "bpm", 0)} />
        <Tile label="Heart rate variability" value={number(recovery.variability.recent)} unit="ms" detail={versusBaseline(recovery.variability, "ms", 0)} />
      </div>

      <div className="mt-6 space-y-6">
        <Card id="body-weight" eyebrow="Weight" title="Weight over time" aside={per}>
          {unavailable(weight.state) ??
            (weight.state === "empty" ? (
              <Empty>No weigh-ins in this range. Log one below, or connect a scale through your phone’s health data.</Empty>
            ) : (
              <TimeSeriesChart
                title={`Weight in ${weightUnit}`}
                labels={labels}
                bucket={bucket}
                series={weightSeries}
                unit={weightUnit}
                decimals={1}
                reference={weight.goal !== null ? { value: weight.goal, label: `Goal ${number(weight.goal, 1)} ${weightUnit}` } : null}
              />
            ))}
          <WeightLog unit={weightUnit} today={data.today} recent={data.recentWeights} />
        </Card>

        <Card id="body-energy" eyebrow="Energy" title="Intake and expenditure" aside={per}>
          {energy.state === "off" ? (
            <>
              <Empty>Food logging is turned off in your Saker app settings, so intake, macros and targets are not shown.</Empty>
              {energy.expenditure.some((value) => value !== null) ? (
                <div className="mt-4">
                  <TimeSeriesChart
                    title="Expenditure in kilocalories a day"
                    labels={labels}
                    bucket={bucket}
                    series={[{ key: "expenditure", label: "Expenditure", kind: "line", tone: "secondary", values: energy.expenditure }]}
                    unit="kcal"
                  />
                </div>
              ) : null}
            </>
          ) : (
            unavailable(energy.state) ??
            (energy.state === "empty" ? (
              <Empty>No food logged in this range. Log meals on the <Link href="/food" prefetch={false} className="text-blue-300 underline-offset-4 hover:underline">Food page</Link> or in the Saker app and they appear here.</Empty>
            ) : (
              <>
                <TimeSeriesChart title="Energy in kilocalories a day" labels={labels} bucket={bucket} series={energySeries} unit="kcal" zeroBased />
                <p className="mt-3 text-xs leading-5 text-zinc-500">
                  Days with nothing logged are left blank and do not count toward averages.{" "}
                  {energy.targetSource === "in_app"
                    ? "Your calorie target follows your training plan and is worked out in the app, so it is not drawn here."
                    : energy.targetSource === "none"
                      ? "No fixed calorie target is set."
                      : "The target line is your plan’s current target applied to every day shown; earlier targets are not kept."}
                </p>
                <div className="mt-5 space-y-3">
                  <h3 className="text-sm font-semibold text-white">Average macros on logged days</h3>
                  {energy.macros.map((macro) => (
                    <Meter key={macro.key} label={macro.label} average={macro.average} target={macro.target} />
                  ))}
                </div>
              </>
            ))
          )}
        </Card>

        <Card id="body-recovery" eyebrow="Recovery" title="Sleep, heart rate and variability" aside={per}>
          {unavailable(recovery.state) ??
            (recovery.state === "empty" ? (
              <Empty>No sleep or heart-rate data in this range. Connect your phone’s health data in the Saker app to see it here.</Empty>
            ) : (
              <div className="grid gap-6 xl:grid-cols-3">
                <div>
                  <h3 className="mb-2 text-sm font-semibold text-white">Sleep</h3>
                  <TimeSeriesChart title="Sleep in hours a night" labels={labels} bucket={bucket} series={single("sleep", "Sleep", "column", recovery.sleepHours)} unit="h" decimals={1} zeroBased />
                </div>
                <div>
                  <h3 className="mb-2 text-sm font-semibold text-white">Resting heart rate</h3>
                  <TimeSeriesChart title="Resting heart rate in beats per minute" labels={labels} bucket={bucket} series={single("resting", "Resting heart rate", "line", recovery.restingHr)} unit="bpm" />
                </div>
                <div>
                  <h3 className="mb-2 text-sm font-semibold text-white">Heart rate variability</h3>
                  <TimeSeriesChart title="Heart rate variability (RMSSD) in milliseconds" labels={labels} bucket={bucket} series={single("hrv", "Heart rate variability", "line", recovery.hrv)} unit="ms" />
                </div>
              </div>
            ))}
        </Card>
      </div>

      <p className="mt-6 max-w-3xl text-xs leading-5 text-zinc-500">
        Days are counted in your profile time zone ({data.timeZone}). Expenditure and trend weight are
        calculated by the Saker app; this page shows the values it stored and does not recalculate them.
        Recovery numbers compare your last 7 days with your own earlier average in this range.
      </p>
    </main>
  );
}
