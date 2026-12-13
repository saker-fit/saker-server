import type { Session, PhaseScheduleEntry } from "../../builder/types.ts";

export interface WeekPhaseInfo {
  phase: string;
  weekInPhase: number;
  phaseWeeks: number;
  overallWeek: number;
  totalWeeks: number;
}

function dominantPhaseForWeek(sessions: Session[], weekNum: number): string | null {
  const weekSessions = sessions.filter((session) => session.week === weekNum && session.phase);
  if (weekSessions.length === 0) {
    return null;
  }

  const counts = new Map<string, number>();
  for (const session of weekSessions) {
    counts.set(session.phase, (counts.get(session.phase) || 0) + 1);
  }

  let best: string | null = null;
  let bestCount = 0;
  for (const [phase, count] of counts) {
    if (count > bestCount) {
      best = phase;
      bestCount = count;
    }
  }

  return best;
}

export function computePhaseSchedule(sessions: Session[], weekCount: number): PhaseScheduleEntry[] {
  if (weekCount === 0 || sessions.length === 0) {
    return [];
  }

  const schedule: PhaseScheduleEntry[] = [];
  for (let week = 1; week <= weekCount; week += 1) {
    const phase = dominantPhaseForWeek(sessions, week);
    if (!phase) {
      continue;
    }

    const last = schedule[schedule.length - 1];
    if (last && last.phase === phase) {
      last.weeks += 1;
    } else {
      schedule.push({ phase, weeks: 1 });
    }
  }

  return schedule;
}

export function getWeekPhaseInfoFromSchedule(
  schedule: PhaseScheduleEntry[],
  weekNum: number,
  totalWeeks: number,
): WeekPhaseInfo | null {
  if (schedule.length === 0) {
    return null;
  }

  let cumulative = 0;
  for (const entry of schedule) {
    if (weekNum <= cumulative + entry.weeks) {
      return {
        phase: entry.phase,
        weekInPhase: weekNum - cumulative,
        phaseWeeks: entry.weeks,
        overallWeek: weekNum,
        totalWeeks,
      };
    }
    cumulative += entry.weeks;
  }

  return null;
}
