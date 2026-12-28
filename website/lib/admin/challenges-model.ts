/**
 * Monthly challenges (`public.challenges`, app migration 20261212120000). The
 * app builds each title from metric, sport and target, so a new challenge
 * needs no app update. Ids are never reused: a different target is a new
 * challenge, and an old one is switched off rather than changed.
 */

export const METRICS = ["distance", "active_minutes", "lifting_sessions", "food_log_days"] as const;
export const SPORTS = ["run", "ride", "walk", "swim"] as const;
export type Metric = (typeof METRICS)[number];
export type Sport = (typeof SPORTS)[number];

export interface Challenge {
  id: string;
  metric: Metric;
  sport: Sport | null;
  target: number;
  sortOrder: number;
  active: boolean;
}

const SPORT_WORD: Record<Sport, string> = { run: "Run", ride: "Ride", walk: "Walk or hike", swim: "Swim" };

/** The title people see in the app, in metric. */
export function challengeTitle(challenge: Pick<Challenge, "metric" | "sport" | "target">): string {
  const t = challenge.target;
  switch (challenge.metric) {
    case "distance":
      return `${SPORT_WORD[challenge.sport ?? "run"]} ${+(t / 1000).toFixed(1)} km`;
    case "active_minutes":
      return `${t} active minutes`;
    case "lifting_sessions":
      return `${t} lifting sessions`;
    case "food_log_days":
      return `Log food on ${t} days`;
  }
}

/**
 * A new challenge from the form: the target in the unit people think in
 * (km for distance), stored in the database's unit (metres). Null when the
 * input is not a challenge the database would accept.
 */
export function newChallenge(input: { metric: unknown; sport: unknown; target: unknown }): Omit<Challenge, "sortOrder" | "active"> | null {
  const metric = String(input.metric ?? "") as Metric;
  if (!METRICS.includes(metric)) return null;
  const sport = metric === "distance" ? (String(input.sport ?? "") as Sport) : null;
  if (metric === "distance" && !SPORTS.includes(sport as Sport)) return null;
  const amount = Number(String(input.target ?? "").trim());
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const limits: Record<Metric, number> = { distance: 5000, active_minutes: 20_000, lifting_sessions: 62, food_log_days: 31 };
  if (amount > limits[metric]) return null;
  if (metric !== "distance" && !Number.isInteger(amount)) return null;
  const target = metric === "distance" ? Math.round(amount * 1000) : amount;
  const id =
    metric === "distance"
      ? `monthly_${sport}_${String(+(amount).toFixed(1)).replace(".", "_")}km`
      : `monthly_${{ active_minutes: "active", lifting_sessions: "lifting", food_log_days: "food" }[metric]}_${amount}${metric === "active_minutes" ? "min" : metric === "food_log_days" ? "days" : ""}`;
  return /^[a-z0-9_]{3,64}$/.test(id) ? { id, metric, sport, target } : null;
}
