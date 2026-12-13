import {
  Card,
  Empty,
  RangeNav,
  formatDayKey,
  formatNumber,
  formatSigned,
} from "@/app/(platform)/_components/analysis-ui";
import TimeSeriesChart from "@/components/charts/TimeSeriesChart";
import { TREND_RANGES, compare, type Comparison, type TrendRange } from "@/lib/trends/model";
import type { TrendsData } from "@/lib/trends/trends-data";

const RANGE_LABELS: Record<TrendRange, string> = { 28: "4 weeks", 84: "12 weeks", 364: "12 months" };

function Unavailable() {
  return <Empty>This could not be loaded just now. Nothing is lost; try again in a few minutes.</Empty>;
}

function changeText(comparison: Comparison, decimals: number, unit: string) {
  if (comparison.change === null) return "–";
  const rounded = Number(comparison.change.toFixed(decimals));
  if (rounded === 0) return "No change";
  const percent = comparison.percent !== null && Math.abs(comparison.percent) >= 1 ? ` (${formatSigned(Math.round(comparison.percent))}%)` : "";
  return `${formatSigned(rounded, decimals)}${unit ? " " + unit : ""}${percent}`;
}

type Row = { label: string; comparison: Comparison; decimals?: number; unit?: string; note?: string };

function ComparisonTable({ caption, rows }: { caption: string; rows: Row[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-white/10 text-xs text-zinc-500">
            <th scope="col" className="py-2 pr-3 font-medium">Measure</th>
            <th scope="col" className="py-2 pr-3 text-right font-medium">This period</th>
            <th scope="col" className="py-2 pr-3 text-right font-medium">Period before</th>
            <th scope="col" className="py-2 text-right font-medium">Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-b border-white/5 align-top">
              <th scope="row" className="py-2 pr-3 font-normal text-zinc-300">
                {row.label}
                {row.note ? <span className="block text-xs text-zinc-500">{row.note}</span> : null}
              </th>
              <td className="py-2 pr-3 text-right text-white">{formatNumber(row.comparison.current, row.decimals ?? 0)}{row.comparison.current !== null && row.unit ? ` ${row.unit}` : ""}</td>
              <td className="py-2 pr-3 text-right text-zinc-300">{formatNumber(row.comparison.previous, row.decimals ?? 0)}{row.comparison.previous !== null && row.unit ? ` ${row.unit}` : ""}</td>
              <td className="py-2 text-right text-zinc-300">{changeText(row.comparison, row.decimals ?? 0, row.unit ?? "")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const share = (part: { due: number; done: number } | null) => (part ? Math.round((part.done / part.due) * 100) : null);

export default function TrendsPage({ data }: { data: TrendsData }) {
  const periodLabel = `${formatDayKey(data.current.start, true)} – ${formatDayKey(data.current.end, true)}, compared with ${formatDayKey(data.previous.start, true)} – ${formatDayKey(data.previous.end, true)}`;

  return (
    <main className="mx-auto w-full max-w-[1100px] px-4 py-5 sm:px-6 lg:px-8">
      <h1 className="text-3xl font-semibold text-white">Trends</h1>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-400">{periodLabel}.</p>
      <RangeNav ranges={TREND_RANGES} current={data.range} labels={RANGE_LABELS} hrefFor={(range) => `/trends?range=${range}`} />

      <div className="mt-5 space-y-5">
        <Card id="trends-training" eyebrow="Training" title="What you did">
          {!data.training ? (
            <Unavailable />
          ) : data.training.sessions.current === 0 && data.training.sessions.previous === 0 ? (
            <Empty>No activities in either period.</Empty>
          ) : (
            <div className="space-y-5">
              <ComparisonTable
                caption="Training, this period compared with the period before"
                rows={[
                  { label: "Sessions", comparison: data.training.sessions },
                  { label: "Time", comparison: data.training.minutes, unit: "min" },
                  ...data.training.sports.flatMap((sport): Row[] => [
                    { label: `${sport.sport}: sessions`, comparison: sport.sessions },
                    { label: `${sport.sport}: time`, comparison: sport.minutes, unit: "min" },
                    ...(sport.distanceKm ? [{ label: `${sport.sport}: distance`, comparison: sport.distanceKm, unit: "km", decimals: 1 }] : []),
                  ]),
                ]}
              />
              <TimeSeriesChart
                title="Training minutes a week"
                labels={data.training.weekly.labels}
                bucket="week"
                unit="min"
                zeroBased
                series={[
                  { key: "current", label: "This period", kind: "column", tone: "primary", values: data.training.weekly.current },
                  { key: "previous", label: "Same week, period before", kind: "line", tone: "muted", values: data.training.weekly.previous },
                ]}
              />
            </div>
          )}
        </Card>

        <Card id="trends-plan" eyebrow="Plan" title="Planned sessions done">
          {!data.plan ? (
            <Unavailable />
          ) : !data.plan.current && !data.plan.previous ? (
            <Empty>No planned sessions were due in either period.</Empty>
          ) : (
            <ComparisonTable
              caption="Planned sessions done, this period compared with the period before"
              rows={[
                {
                  label: "Done, of those due",
                  // Percentage points; a relative change of a percentage would mislead.
                  comparison: { ...compare(share(data.plan.current), share(data.plan.previous)), percent: null },
                  unit: "%",
                  note: [
                    data.plan.current ? `This period: ${data.plan.current.done} of ${data.plan.current.due}` : null,
                    data.plan.previous ? `Before: ${data.plan.previous.done} of ${data.plan.previous.due}` : null,
                  ].filter(Boolean).join(" · "),
                },
              ]}
            />
          )}
        </Card>

        <Card id="trends-body" eyebrow="Body" title="Averages">
          {!data.body ? (
            <Unavailable />
          ) : (
            <ComparisonTable
              caption="Body averages, this period compared with the period before"
              rows={[
                {
                  label: "Weight",
                  comparison: data.body.weight,
                  unit: data.weightUnit,
                  decimals: 1,
                  note: `Average of weigh-in days (${data.body.weightDays.current} and ${data.body.weightDays.previous})`,
                },
                ...(data.body.intake === "unavailable"
                  ? [{
                      label: "Calories eaten",
                      comparison: compare(null, null),
                      note: "Your food log could not be read just now.",
                    }]
                  : data.body.intake
                    ? [{
                        label: "Calories eaten",
                        comparison: data.body.intake,
                        unit: "kcal",
                        note: `Average of days with food logged (${data.body.intakeDays.current} and ${data.body.intakeDays.previous})`,
                      }]
                    : []),
                { label: "Sleep", comparison: data.body.sleepHours, unit: "h", decimals: 1 },
                { label: "Resting heart rate", comparison: data.body.restingHr, unit: "bpm" },
                { label: "Steps", comparison: data.body.steps },
              ]}
            />
          )}
        </Card>

        <p className="text-xs leading-5 text-zinc-500">
          A dash means there was no data in that period, which is not the same as zero. A session recorded twice (for example in the app and
          by your watch) is counted once.
        </p>
      </div>
    </main>
  );
}
