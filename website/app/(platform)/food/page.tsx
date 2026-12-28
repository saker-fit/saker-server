import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import FoodPage from "@/app/(platform)/food/_components/food-page";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { loadFoodDay } from "@/lib/food/food-data";
import { isValidPlanDateString } from "@/lib/plans/planDates";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata = {
  title: "Food",
  description: "Log what you eat and see the day's calories and macros.",
};

export const dynamic = "force-dynamic";

export default async function FoodRoutePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [headerStore, params] = await Promise.all([headers(), searchParams]);
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Food" nextPath={getCurrentRequestPath(headerStore.get(CURRENT_PATH_HEADER), "/food")} />;
  }
  const requested = typeof params.date === "string" && isValidPlanDateString(params.date) ? params.date : null;
  const client = (await createSupabaseServerClient()) as unknown as Parameters<typeof loadFoodDay>[0];
  // The key gives each day its own form state when moving between days.
  const day = await loadFoodDay(client, user.id, requested);
  return <FoodPage key={day.date} day={day} />;
}
