"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { loadBodyPreferences } from "@/lib/body/body-data";
import { MAX_WEIGHT_KG, MIN_WEIGHT_KG, toKg } from "@/lib/imports/weight-history";
import { getDateStringInTimeZone, getZonedInstantIso, isValidPlanDateString } from "@/lib/plans/planDates";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type WeightActionResult = { ok: boolean; message: string };

const FAILED = "That could not be saved just now. Please try again.";
const refuse = (message: string): WeightActionResult => ({ ok: false, message });

const weighIn = z.object({
  value: z.number().positive(),
  // Sent with the form, so a changed unit setting never turns 80 kg into 80 lb.
  unit: z.enum(["kg", "lb"]),
  date: z.string().refine(isValidPlanDateString),
});

async function begin() {
  const user = await getSessionUser();
  if (!user) return "Sign in again to change your weigh-ins.";
  const limit = await checkRateLimit(RATE_LIMITS.journalWrite, user.id);
  if (!limit.allowed) return `Too many changes in a short time. Wait ${limit.retryAfterSeconds} seconds and try again.`;
  return { userId: user.id, client: await createSupabaseServerClient() };
}

export async function logWeightAction(input: unknown): Promise<WeightActionResult> {
  const parsed = weighIn.safeParse(input);
  if (!parsed.success) return refuse("Enter your weight as a number.");
  const { value, unit, date } = parsed.data;
  const kg = toKg(value, unit);
  if (kg < MIN_WEIGHT_KG || kg > MAX_WEIGHT_KG) return refuse(`${value} ${unit} does not look right. Check the number.`);
  const begun = await begin();
  if (typeof begun === "string") return refuse(begun);
  const { client, userId } = begun;
  const { timeZone } = await loadBodyPreferences(client as unknown as Parameters<typeof loadBodyPreferences>[0], userId);
  const now = new Date();
  const today = getDateStringInTimeZone(now, timeZone);
  if (date > today) return refuse("Choose today or an earlier day.");
  // Today is now; an earlier day has no time, so it gets a usual morning weigh-in.
  const loggedAt = date === today ? now.toISOString() : getZonedInstantIso(date, "08:00", timeZone);
  const { error } = await client.from("weight_logs").insert({ user_id: userId, weight_kg: kg, logged_at: loggedAt, log_source: "manual" });
  if (error) {
    reportDiagnostic("body.weight_log", "failed", error);
    return refuse(FAILED);
  }
  revalidatePath("/body");
  revalidatePath("/dashboard");
  return { ok: true, message: `${value} ${unit} saved.` };
}

export async function deleteWeightAction(input: unknown): Promise<WeightActionResult> {
  const id = z.number().int().positive().safeParse(input);
  if (!id.success) return refuse("That weigh-in could not be found.");
  const begun = await begin();
  if (typeof begun === "string") return refuse(begun);
  const { error } = await begun.client.from("weight_logs").delete().eq("user_id", begun.userId).eq("id", id.data)
    .not("log_source", "in", "(health_connect,apple_health)");
  if (error) {
    reportDiagnostic("body.weight_delete", "failed", error);
    return refuse("That could not be removed just now. Please try again.");
  }
  revalidatePath("/body");
  revalidatePath("/dashboard");
  return { ok: true, message: "Weigh-in removed." };
}
