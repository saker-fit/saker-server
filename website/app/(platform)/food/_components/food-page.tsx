import Link from "next/link";

import { BarRow, Card, Empty, formatDayKey, formatNumber } from "@/app/(platform)/_components/analysis-ui";
import AddFood from "@/app/(platform)/food/_components/add-food";
import CopyDay from "@/app/(platform)/food/_components/copy-day";
import EntryRow from "@/app/(platform)/food/_components/entry-row";
import { addDays } from "@/lib/body/model";
import type { FoodDay } from "@/lib/food/food-data";

const linkClass =
  "inline-flex min-h-10 items-center rounded-lg border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-200 transition-colors hover:bg-white/10";

const dayHref = (date: string, today: string) => (date === today ? "/food" : `/food?date=${date}`);

function dayTitle(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === addDays(today, -1)) return "Yesterday";
  return formatDayKey(date, true);
}

export default function FoodPage({ day }: { day: FoodDay }) {
  const { date, today, totals, targets, meals } = day;
  const rows = [
    { label: "Calories", value: totals.calories, target: targets?.calories ?? null, unit: "kcal" },
    { label: "Protein", value: totals.protein_g, target: targets?.protein ?? null, unit: "g" },
    { label: "Carbs", value: totals.carbs_g, target: targets?.carbs ?? null, unit: "g" },
    { label: "Fat", value: totals.fat_g, target: targets?.fat ?? null, unit: "g" },
  ];
  return (
    <main className="mx-auto w-full max-w-[1100px] px-4 py-5 sm:px-6 lg:px-8">
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">Food</p>
        <h1 className="mt-1 text-2xl font-semibold text-white">{dayTitle(date, today)}</h1>
      </header>

      <nav aria-label="Day" className="mt-4 flex flex-wrap items-center gap-2">
        <Link href={dayHref(addDays(date, -1), today)} prefetch={false} className={linkClass}>← Earlier</Link>
        {date < today ? <Link href={dayHref(addDays(date, 1), today)} prefetch={false} className={linkClass}>Later →</Link> : null}
        <form action="/food" className="flex items-center gap-2">
          <input
            type="date" name="date" aria-label="Go to a day" defaultValue={date} max={today} required
            className="min-h-10 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-sm text-zinc-100 [color-scheme:dark]"
          />
          <button type="submit" className={linkClass}>Go</button>
        </form>
      </nav>

      {!day.enabled ? (
        <div className="mt-6">
          <Empty>Food logging is turned off in your Saker app settings. Turn it on there to log food here.</Empty>
        </div>
      ) : (
        <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_24rem]">
          <div className="space-y-6">
            <Card id="food-totals" eyebrow="Total" title={meals ? `${formatNumber(totals.calories)} kcal` : "Not available"}>
              {meals ? (
                <div className="space-y-3">
                  {rows.map((row) =>
                    row.target ? (
                      <BarRow
                        key={row.label} label={row.label} share={row.value / row.target}
                        value={`${formatNumber(row.value)} of ${formatNumber(row.target)} ${row.unit}`}
                        description={`${row.label}: ${formatNumber(row.value)} of ${formatNumber(row.target)} ${row.unit}`}
                      />
                    ) : (
                      <p key={row.label} className="flex justify-between gap-3 text-sm text-zinc-300">
                        <span>{row.label}</span>
                        <span className="text-zinc-100">{formatNumber(row.value)} {row.unit}</span>
                      </p>
                    ),
                  )}
                  {targets?.source === "in_app" ? (
                    <p className="text-xs leading-5 text-zinc-500">Your target follows your training plan and is worked out in the app, so it is not shown here.</p>
                  ) : null}
                </div>
              ) : (
                <Empty>Your food log could not be loaded just now. Nothing is lost; try again in a few minutes.</Empty>
              )}
            </Card>

            {meals?.length === 0 ? <Empty>Nothing logged on this day yet.</Empty> : null}
            {meals?.map((group) => (
              <Card key={group.meal} id={`meal-${group.meal.replace(" ", "-").toLowerCase()}`} eyebrow={`${formatNumber(group.calories)} kcal`} title={group.meal}>
                <ul className="divide-y divide-white/5">
                  {group.entries.map((entry) => <EntryRow key={`${entry.id}-${entry.quantity}`} entry={entry} />)}
                </ul>
              </Card>
            ))}
          </div>

          <div className="space-y-6">
            <Card id="food-add" eyebrow="Log" title="Add food">
              <AddFood date={date} isToday={date === today} timeZone={day.timeZone} recent={day.recent} />
            </Card>
            <Card id="food-copy" eyebrow="Same as before" title="Copy a day">
              <CopyDay date={date} today={today} yesterday={addDays(date, -1)} />
            </Card>
          </div>
        </div>
      )}
      <p className="mt-6 max-w-3xl text-xs leading-5 text-zinc-500">
        Days follow your profile time zone ({day.timeZone}). What you log here appears in the Saker app too. To scan a barcode, use the app.
      </p>
    </main>
  );
}
