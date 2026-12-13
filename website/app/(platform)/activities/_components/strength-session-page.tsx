import Link from "next/link";

import {
  BarRow,
  Card,
  Tile,
  formatDayKey,
  formatNumber,
  formatSigned,
} from "@/app/(platform)/_components/analysis-ui";
import { METRIC_LABEL, metricUnit, type SessionExercise, type SessionPageData } from "@/lib/strength/views";

function clock(value: string, timeZone: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  } catch {
    return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  }
}

function longDate(key: string) {
  const date = new Date(key + "T00:00:00Z");
  return Number.isNaN(date.getTime())
    ? key
    : date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function comparison(exercise: SessionExercise, unit: string) {
  const { previous } = exercise;
  if (!previous) return "First time you logged this exercise";
  const when = formatDayKey(previous.date, true);
  if (previous.delta === null) return `Last done ${when}`;
  if (previous.delta === 0) return `Same as last time (${when})`;
  return `${formatSigned(previous.delta, 1)} ${unit} vs last time (${when})`;
}

function ExerciseBlock({ exercise, weightUnit }: { exercise: SessionExercise; weightUnit: string }) {
  const unit = metricUnit(exercise.metric, weightUnit as "kg" | "lb");
  const showWeight = exercise.sets.some((set) => set.weight !== null);
  const showReps = exercise.sets.some((set) => set.reps !== null);
  const showTime = exercise.sets.some((set) => set.timeSeconds);
  const showDistance = exercise.sets.some((set) => set.distanceMeters);
  const showRpe = exercise.sets.some((set) => set.rpe !== null);
  const showEstimate = exercise.sets.some((set) => set.estimate !== null);

  return (
    <article className="rounded-lg border border-white/10 bg-white/[0.03] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="text-lg font-semibold text-white">
            {exercise.href ? (
              <Link href={exercise.href} prefetch={false} className="underline-offset-4 hover:underline focus-visible:underline">
                {exercise.name}
              </Link>
            ) : (
              exercise.name
            )}
          </h3>
          <p className="mt-1 text-sm text-zinc-400">
            {[exercise.primaryMuscle, `${exercise.workingSets} working ${exercise.workingSets === 1 ? "set" : "sets"}`, exercise.volume !== null ? `${formatNumber(exercise.volume)} ${weightUnit} volume` : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className="text-right">
          {exercise.headline !== null ? (
            <p className="text-sm text-zinc-400">
              {METRIC_LABEL[exercise.metric]}{" "}
              <span className="text-base font-semibold text-white">{formatNumber(exercise.headline, 1)} {unit}</span>
              {exercise.isRecord ? <span className="ml-2 rounded-md bg-emerald-400/10 px-1.5 py-0.5 text-xs font-semibold text-emerald-200">Best yet</span> : null}
            </p>
          ) : null}
          <p className="mt-1 text-xs text-zinc-500">
            {exercise.previous ? (
              <Link href={exercise.previous.href} prefetch={false} className="underline-offset-4 hover:text-zinc-300 hover:underline">
                {comparison(exercise, unit)}
              </Link>
            ) : (
              comparison(exercise, unit)
            )}
          </p>
        </div>
      </div>

      {exercise.notes ? <p className="mt-3 text-sm leading-6 text-zinc-400">{exercise.notes}</p> : null}

      {exercise.sets.length ? (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm tabular-nums">
            <caption className="sr-only">Sets of {exercise.name}</caption>
            <thead className="text-xs text-zinc-500">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">Set</th>
                {showWeight ? <th scope="col" className="px-3 py-2 text-right font-medium">Weight ({weightUnit})</th> : null}
                {showReps ? <th scope="col" className="px-3 py-2 text-right font-medium">Reps</th> : null}
                {showTime ? <th scope="col" className="px-3 py-2 text-right font-medium">Time (s)</th> : null}
                {showDistance ? <th scope="col" className="px-3 py-2 text-right font-medium">Distance (m)</th> : null}
                {showRpe ? <th scope="col" className="px-3 py-2 text-right font-medium">RPE</th> : null}
                {showEstimate ? <th scope="col" className="py-2 pl-3 text-right font-medium">Est. 1RM ({weightUnit})</th> : null}
              </tr>
            </thead>
            <tbody>
              {exercise.sets.map((set, index) => (
                <tr key={index} className={"border-t border-white/5 " + (set.warmUp ? "text-zinc-500" : "text-zinc-200")}>
                  <th scope="row" className="py-2 pr-3 font-normal">
                    {set.warmUp ? "Warm-up" : (set.number ?? index + 1)}
                  </th>
                  {showWeight ? <td className="px-3 py-2 text-right">{formatNumber(set.weight, 1)}</td> : null}
                  {showReps ? <td className="px-3 py-2 text-right">{formatNumber(set.reps)}</td> : null}
                  {showTime ? <td className="px-3 py-2 text-right">{formatNumber(set.timeSeconds ?? null)}</td> : null}
                  {showDistance ? <td className="px-3 py-2 text-right">{formatNumber(set.distanceMeters ?? null)}</td> : null}
                  {showRpe ? <td className="px-3 py-2 text-right">{formatNumber(set.rpe, 1)}</td> : null}
                  {showEstimate ? (
                    <td className={"py-2 pl-3 text-right " + (set.isBest ? "font-semibold text-white" : "")}>
                      {formatNumber(set.estimate, 1)}
                      {set.isBest ? <span className="sr-only"> (best set)</span> : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-3 text-sm text-zinc-500">No completed sets were logged for this exercise.</p>
      )}
    </article>
  );
}

export default function StrengthSessionPage({ data, timeZone }: { data: SessionPageData; timeZone: string }) {
  const unit = data.weightUnit;
  const topMuscle = data.muscles[0]?.sets ?? 0;
  const started = data.startedAt ? clock(data.startedAt, timeZone) : null;
  const logged = clock(data.completedAt, timeZone);

  return (
    <main className="mx-auto w-full max-w-[1100px] px-4 py-5 sm:px-6 lg:px-8">
      <header>
        <p className="flex flex-wrap gap-x-4 text-sm">
          <Link href={`/activities?range=all&activity=${encodeURIComponent(data.id)}`} prefetch={false} className="text-zinc-400 underline-offset-4 hover:text-white hover:underline">
            ← Activities
          </Link>
          <Link href="/strength" prefetch={false} className="text-zinc-400 underline-offset-4 hover:text-white hover:underline">
            Strength overview
          </Link>
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-white">{data.title}</h1>
        <p className="mt-1 text-sm text-zinc-400">
          {longDate(data.date)}
          {started ? ` · started ${started}` : logged ? ` · logged at ${logged}` : ""}
        </p>
      </header>

      <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Duration" value={formatNumber(data.durationMinutes)} unit="min" />
        <Tile label="Working sets" value={formatNumber(data.workingSets)} detail={`${data.exercises.length} ${data.exercises.length === 1 ? "exercise" : "exercises"}`} />
        <Tile label="Volume" value={formatNumber(data.volume)} unit={unit} detail="Weight × reps across working sets" />
        <Tile
          label="Average heart rate"
          value={formatNumber(data.avgHrBpm !== null ? Math.round(data.avgHrBpm) : null)}
          unit="bpm"
          detail={data.avgHrBpm === null ? "No heart rate was recorded" : data.maxHrBpm !== null ? `Peak ${Math.round(data.maxHrBpm)} bpm` : null}
        />
      </div>

      {data.records > 0 ? (
        <p className="mt-4 rounded-lg border border-emerald-400/20 bg-emerald-400/[0.06] px-4 py-3 text-sm text-emerald-100">
          {data.records === 1 ? "One exercise" : `${data.records} exercises`} beat every earlier session here. Look for “Best yet” below.
        </p>
      ) : null}

      {data.notes ? <p className="mt-4 max-w-3xl text-sm leading-6 text-zinc-300">{data.notes}</p> : null}

      <section aria-labelledby="session-exercises" className="mt-6">
        <h2 id="session-exercises" className="text-xl font-semibold text-white">Exercises</h2>
        <div className="mt-3 space-y-4">
          {data.exercises.length ? (
            data.exercises.map((exercise) => <ExerciseBlock key={exercise.id} exercise={exercise} weightUnit={unit} />)
          ) : (
            <p className="rounded-lg border border-dashed border-white/10 px-4 py-6 text-sm text-zinc-400">No exercises were logged in this workout.</p>
          )}
        </div>
      </section>

      {data.muscles.length ? (
        <div className="mt-6">
          <Card id="session-muscles" eyebrow="Muscles" title="Where the work went" aside="Working sets by primary muscle">
            <div className="space-y-3">
              {data.muscles.map((row) => (
                <BarRow
                  key={row.muscle}
                  label={row.muscle}
                  share={topMuscle ? row.sets / topMuscle : 0}
                  value={`${row.sets} ${row.sets === 1 ? "set" : "sets"}`}
                  description={`${row.muscle}: ${row.sets} working sets`}
                />
              ))}
            </div>
          </Card>
        </div>
      ) : null}

      <nav aria-label="Other workouts" className="mt-6 grid gap-3 sm:grid-cols-2">
        {data.older ? (
          <Link href={data.older.href} prefetch={false} className="rounded-lg border border-white/10 bg-white/[0.03] p-4 transition-colors hover:bg-white/[0.06]">
            <span className="text-xs text-zinc-500">Previous workout</span>
            <span className="mt-1 block font-semibold text-zinc-100">{data.older.title}</span>
            <span className="text-sm text-zinc-500">{formatDayKey(data.older.date, true)}</span>
          </Link>
        ) : <span />}
        {data.newer ? (
          <Link href={data.newer.href} prefetch={false} className="rounded-lg border border-white/10 bg-white/[0.03] p-4 transition-colors hover:bg-white/[0.06] sm:text-right">
            <span className="text-xs text-zinc-500">Next workout</span>
            <span className="mt-1 block font-semibold text-zinc-100">{data.newer.title}</span>
            <span className="text-sm text-zinc-500">{formatDayKey(data.newer.date, true)}</span>
          </Link>
        ) : null}
      </nav>

      <p className="mt-6 max-w-3xl text-xs leading-5 text-zinc-500">
        Estimated 1RM uses the lower of the Epley and Brzycki formulas on working sets of 1 to 10 reps; warm-up sets are listed but not counted. Comparisons are with your last earlier session of the same exercise.
      </p>
    </main>
  );
}
