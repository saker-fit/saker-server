import Link from "next/link";

import {
  BarRow,
  Card,
  Empty,
  RangeNav,
  Tile,
  formatDayKey,
  formatNumber,
  formatSigned,
} from "@/app/(platform)/_components/analysis-ui";
import TimeSeriesChart from "@/components/charts/TimeSeriesChart";
import {
  METRIC_LABEL,
  STRENGTH_RANGES,
  STRENGTH_RANGE_LABELS,
  metricUnit,
  type StrengthOverview,
} from "@/lib/strength/views";

export const STRENGTH_METHOD_NOTE =
  "A working set is a completed set that is not a warm-up. Estimated 1RM uses the lower of the Epley and Brzycki formulas on sets of 1 to 10 reps, so it is an estimate, not a tested max.";

export default function StrengthPage({
  data,
  state,
}: {
  data: StrengthOverview;
  state: "ready" | "empty" | "unavailable";
}) {
  const unit = data.weightUnit;
  const topMuscle = data.muscles[0]?.sets ?? 0;

  return (
    <main className="mx-auto w-full max-w-[1480px] px-4 py-5 sm:px-6 lg:px-8">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">Strength</p>
        <h1 className="mt-1 text-2xl font-semibold text-white">Your lifting, exercise by exercise</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">
          Every set you logged in the Saker app: how much you train, which muscles get the work, and how each lift is moving.
        </p>
      </header>

      <RangeNav ranges={STRENGTH_RANGES} current={data.range} labels={STRENGTH_RANGE_LABELS} hrefFor={(range) => `/strength?range=${range}`} />

      {state === "unavailable" ? (
        <div className="mt-5">
          <Empty>Your workouts could not be loaded just now. Nothing is lost; try again in a few minutes.</Empty>
        </div>
      ) : state === "empty" ? (
        <div className="mt-5">
          <Empty>
            No workouts logged yet. Log a workout set by set in the Saker app, or{" "}
            <Link href="/migrate" prefetch={false} className="text-zinc-200 underline underline-offset-4 hover:text-white">
              bring your history over from Hevy or Strong
            </Link>
            , and it appears here.
          </Empty>
        </div>
      ) : (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Tile label="Sessions" value={formatNumber(data.sessions)} detail={STRENGTH_RANGE_LABELS[data.range]} />
            <Tile
              label="Working sets"
              value={formatNumber(data.workingSets)}
              detail={data.setsPerWeek !== null ? `${formatNumber(data.setsPerWeek, 1)} a week on average` : null}
            />
            <Tile label="Volume" value={formatNumber(data.volume)} unit={unit} detail="Weight × reps across working sets" />
            <Tile label="Exercises trained" value={formatNumber(data.exerciseCount)} />
          </div>

          <div className="mt-6 space-y-6">
            <Card id="strength-weeks" eyebrow="Training" title="Working sets each week" aside="Weeks end today">
              {data.sessions ? (
                <TimeSeriesChart
                  title="Working sets per week"
                  labels={data.weeks.labels}
                  bucket="week"
                  series={[{ key: "sets", label: "Working sets", kind: "column", tone: "primary", values: data.weeks.sets }]}
                  unit="sets"
                  zeroBased
                />
              ) : (
                <Empty>No workouts in this range. Choose a longer range to see earlier training.</Empty>
              )}
            </Card>

            {data.muscles.length ? (
              <Card id="strength-muscles" eyebrow="Muscles" title="Where the work went" aside="Working sets by primary muscle">
                <div className="space-y-3">
                  {data.muscles.map((row) => (
                    <BarRow
                      key={row.muscle}
                      label={row.muscle}
                      share={topMuscle ? row.sets / topMuscle : 0}
                      value={`${formatNumber(row.sets)} sets · ${formatNumber(row.perWeek, 1)} a week`}
                      description={`${row.muscle}: ${row.sets} working sets, ${row.perWeek} a week on average`}
                    />
                  ))}
                </div>
                <p className="mt-4 text-xs leading-5 text-zinc-500">
                  Each exercise counts toward its primary muscle only, so muscles that mostly assist (forearms in rows, triceps in presses) read lower than the work they do.
                </p>
              </Card>
            ) : null}

            {data.exercises.length ? (
              <Card id="strength-exercises" eyebrow="Exercises" title="Each lift in this range" aside="Most trained first">
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm tabular-nums">
                    <thead className="text-xs text-zinc-500">
                      <tr>
                        <th scope="col" className="py-2 pr-3 font-medium">Exercise</th>
                        <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">Muscle</th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">Sessions</th>
                        <th scope="col" className="hidden px-3 py-2 text-right font-medium sm:table-cell">Last done</th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">Best</th>
                        <th scope="col" className="py-2 pl-3 text-right font-medium">Change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.exercises.map((row) => {
                        const rowUnit = metricUnit(row.metric, unit);
                        return (
                          <tr key={row.key} className="border-t border-white/5">
                            <th scope="row" className="max-w-[14rem] py-2.5 pr-3 font-normal">
                              <Link href={row.href} prefetch={false} className="font-semibold text-zinc-100 underline-offset-4 hover:underline focus-visible:underline">
                                {row.name}
                              </Link>
                            </th>
                            <td className="hidden px-3 py-2.5 text-zinc-400 md:table-cell">{row.primaryMuscle ?? "–"}</td>
                            <td className="px-3 py-2.5 text-right text-zinc-300">{row.sessions}</td>
                            <td className="hidden px-3 py-2.5 text-right text-zinc-400 sm:table-cell">{formatDayKey(row.lastDate)}</td>
                            <td className="px-3 py-2.5 text-right text-zinc-100" title={METRIC_LABEL[row.metric]}>
                              {row.best !== null ? `${formatNumber(row.best, 1)} ${rowUnit}` : "–"}
                            </td>
                            <td className="py-2.5 pl-3 text-right text-zinc-400">
                              {row.change === null ? "–" : row.change === 0 ? "Same" : `${formatSigned(row.change, 1)} ${rowUnit}`}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="mt-4 text-xs leading-5 text-zinc-500">
                  Best is the estimated 1RM for weighted lifts (the heaviest set when every set was above 10 reps), the most reps in one set for bodyweight exercises, and the longest set for timed ones. Change compares your latest session with your first one in this range.
                </p>
              </Card>
            ) : null}

            {data.recent.length ? (
              <Card id="strength-recent" eyebrow="Sessions" title="Latest workouts" aside={<Link href="/activities?type=strength" prefetch={false} className="underline-offset-4 hover:underline">All activities</Link>}>
                <ul className="divide-y divide-white/5">
                  {data.recent.map((session) => (
                    <li key={session.id}>
                      <Link href={session.href} prefetch={false} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-md py-3 hover:bg-white/[0.03] focus-visible:bg-white/[0.05]">
                        <span className="min-w-0">
                          <span className="font-semibold text-zinc-100">{session.title}</span>
                          <span className="ml-2 text-sm text-zinc-500">{formatDayKey(session.date, true)}</span>
                        </span>
                        <span className="text-sm text-zinc-400">
                          {[
                            `${session.exerciseCount} exercises`,
                            `${session.workingSets} working sets`,
                            session.volume !== null ? `${formatNumber(session.volume)} ${unit}` : null,
                            session.durationMinutes ? `${session.durationMinutes} min` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
          </div>

          <p className="mt-6 max-w-3xl text-xs leading-5 text-zinc-500">{STRENGTH_METHOD_NOTE}</p>
        </>
      )}
    </main>
  );
}
