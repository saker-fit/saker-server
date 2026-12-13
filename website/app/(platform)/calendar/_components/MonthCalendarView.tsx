"use client";

import type { CalendarDay } from "@/lib/app-calendar/types";
import CalendarDayCell from "@/app/(platform)/calendar/_components/CalendarDayCell";
import { weekdayLabels } from "@/app/(platform)/calendar/_components/calendar-ui";
import { createEmptyDayBucket, type CalendarDayBuckets } from "@/app/(platform)/calendar/_components/types";

export default function MonthCalendarView({
  buckets,
  days,
  onSelectDate,
  today,
}: {
  buckets: CalendarDayBuckets;
  days: CalendarDay[];
  onSelectDate: (date: string) => void;
  today: string;
}) {
  return (
    <section className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.02))] p-4">
      <div className="grid grid-cols-7 gap-2 pb-3 text-center text-sm font-semibold uppercase text-zinc-500">
        {weekdayLabels.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-7">
        {days.map((day) => (
          <CalendarDayCell
            key={day.date}
            bucket={buckets[day.date] ?? createEmptyDayBucket()}
            compact
            day={day}
            onSelectDate={onSelectDate}
            today={today}
          />
        ))}
      </div>
    </section>
  );
}
