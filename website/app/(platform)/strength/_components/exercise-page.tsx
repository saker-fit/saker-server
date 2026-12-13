import Link from "next/link";

import {
  Card,
  Empty,
  RangeNav,
  Tile,
  formatDayKey,
  formatNumber,
  formatSigned,
} from "@/app/(platform)/_components/analysis-ui";
import { STRENGTH_METHOD_NOTE } from "@/app/(platform)/strength/_components/strength-page";
import TimeSeriesChart, { type ChartSeries } from "@/components/charts/TimeSeriesChart";
import {
  METRIC_BEST_LABEL,
  METRIC_LABEL,
  STRENGTH_RANGES,
  STRENGTH_RANGE_LABELS,
  metricUnit,
  type DisplaySet,
  type ExercisePageData,
} from "@/lib/strength/views";

/** "100 × 5", "12 reps" or "45 s", whichever the set was logged as. */
export function setText(set: DisplaySet): string {
  if (set.weight !== null && set.reps !== null) return `${formatNumber(set.weight, 1)} × ${set.reps}`;
  if (set.reps !== null) return `${set.reps} reps`;
  if (set.timeSeconds) return `${set.timeSeconds} s`;
  return set.weight !== null ? formatNumber(set.weight, 1) : "–";
}

export default function ExercisePage({ data }: { data: ExercisePageData }) {
  const unit = data.weightUnit;
  const headlineUnit = metricUnit(data.metric, unit);
  const headlineLabel = METRIC_LABEL[data.metric];
  const labels = data.sessions.map((session) => session.date);

  const headlineSeries: ChartSeries[] = [
    { key: "headline", label: headlineLabel, kind: "line", tone: "primary", values: data.sessions.map((session) => session.headline) } satisfies ChartSeries,
    ...(data.metric === "weight"
      ? [{ key: "top", label: "Heaviest set", kind: "dots", tone: "muted", values: data.sessions.map((session) => session.topWeight) } satisfies ChartSeries]
      : []),
  ];
  const hasVolume = data.sessions.some((session) => session.volume !== null);
  const newestFirst = [...data.sessions].reverse();

  return (
    <main className="mx-auto w-full max-w-[1480px] px-4 py-5 sm:px-6 lg:px-8">
      <header>
        <p className="text-sm">
          <Link href="/strength" prefetch={false} className="text-zinc-400 underline-offset-4 hover:text-white hover:underline">
            ← Strength
          </Link>
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-white">{data.name}</h1>
        <p className="mt-1 text-sm text-zinc-400">
          {[data.primaryMuscle, data.equipment, `${data.totalSessions} ${data.totalSessions === 1 ? "session" : "sessions"} logged`].filter(Boolean).join(" · ")}
        </p>
      </header>

      <RangeNav ranges={STRENGTH_RANGES} current={data.range} labels={STRENGTH_RANGE_LABELS} hrefFor={(range) => `/strength/${data.key}?range=${range}`} />

      <div className="mt-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Tile label={METRIC_BEST_LABEL[data.metric]} value={formatNumber(data.best, 1)} unit={headlineUnit} detail={STRENGTH_RANGE_LABELS[data.range]} />
        <Tile
          label="Latest session"
          value={formatNumber(data.latest, 1)}
          unit={headlineUnit}
          detail={
            data.change === null
              ? null
              : data.change === 0
                ? "Same as your first session in this range"
                : `${formatSigned(data.change, 1)} ${headlineUnit} since your first session in this range`
          }
        />
        <Tile label="Sessions" value={formatNumber(data.sessions.length)} detail={STRENGTH_RANGE_LABELS[data.range]} />
        <Tile label="Last done" value={data.lastDate ? formatDayKey(data.lastDate) : "–"} detail={data.lastDate ? data.lastDate.slice(0, 4) : null} />
      </div>

      <div className="mt-6 space-y-6">
        <Card id="exercise-trend" eyebrow="Progress" title={`${headlineLabel} by session`} aside="One point per session">
          {data.sessions.length ? (
            <TimeSeriesChart
              title={`${data.name}: ${headlineLabel.toLowerCase()} in ${headlineUnit}, by session`}
              labels={labels}
              series={headlineSeries}
              unit={headlineUnit}
              decimals={1}
            />
          ) : (
            <Empty>No sessions of this exercise in this range. Choose a longer range to see earlier ones.</Empty>
          )}
        </Card>

        {hasVolume ? (
          <Card id="exercise-volume" eyebrow="Work" title="Volume by session" aside="Weight × reps across working sets">
            <TimeSeriesChart
              title={`${data.name}: volume in ${unit}, by session`}
              labels={labels}
              series={[{ key: "volume", label: "Volume", kind: "column", tone: "primary", values: data.sessions.map((session) => session.volume) }]}
              unit={unit}
              zeroBased
            />
          </Card>
        ) : null}

        {data.records.length ? (
          <Card id="exercise-records" eyebrow="Personal bests" title="Your best so far" aside="All time">
            <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {data.records.map((record) => (
                <div key={record.label} className="rounded-lg border border-white/10 bg-white/[0.035] p-4">
                  <dt className="text-xs text-zinc-500">{record.label}</dt>
                  <dd className="mt-1">
                    <span className="text-xl font-semibold text-white">{formatNumber(record.value, 1)}</span>
                    <span className="ml-1 text-sm text-zinc-400">{record.unit}</span>
                    <span className="mt-1 block text-xs leading-5 text-zinc-500">
                      {record.detail ? `${record.detail} · ` : ""}
                      <Link href={record.href} prefetch={false} className="underline-offset-4 hover:text-zinc-300 hover:underline">
                        {formatDayKey(record.date, true)}
                      </Link>
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
        ) : null}

        {newestFirst.length ? (
          <Card id="exercise-sessions" eyebrow="History" title="Every session in this range" aside="Newest first">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm tabular-nums">
                <thead className="text-xs text-zinc-500">
                  <tr>
                    <th scope="col" className="py-2 pr-3 font-medium">Date</th>
                    <th scope="col" className="px-3 py-2 font-medium">Working sets ({data.metric === "weight" || data.metric === "load" ? `${unit} × reps` : headlineUnit})</th>
                    {hasVolume ? <th scope="col" className="hidden px-3 py-2 text-right font-medium sm:table-cell">Volume</th> : null}
                    <th scope="col" className="py-2 pl-3 text-right font-medium">{headlineLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {newestFirst.map((session) => (
                    <tr key={session.activityId} className="border-t border-white/5 align-top">
                      <th scope="row" className="whitespace-nowrap py-2.5 pr-3 font-normal">
                        <Link href={session.href} prefetch={false} className="font-semibold text-zinc-100 underline-offset-4 hover:underline focus-visible:underline">
                          {formatDayKey(session.date, true)}
                        </Link>
                      </th>
                      <td className="px-3 py-2.5 text-zinc-300">{session.sets.map(setText).join(", ") || "–"}</td>
                      {hasVolume ? (
                        <td className="hidden px-3 py-2.5 text-right text-zinc-400 sm:table-cell">{session.volume !== null ? `${formatNumber(session.volume)} ${unit}` : "–"}</td>
                      ) : null}
                      <td className="whitespace-nowrap py-2.5 pl-3 text-right text-zinc-100">
                        {session.headline !== null ? `${formatNumber(session.headline, 1)} ${headlineUnit}` : "–"}
                        {session.isRecord ? <span className="ml-2 rounded-md bg-emerald-400/10 px-1.5 py-0.5 text-xs font-semibold text-emerald-200">Best yet</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ) : null}
      </div>

      <p className="mt-6 max-w-3xl text-xs leading-5 text-zinc-500">
        {STRENGTH_METHOD_NOTE} A session with only sets above 10 reps has no estimate and is left blank. “Best yet” marks a session that beat every earlier session of this exercise.
      </p>
    </main>
  );
}
