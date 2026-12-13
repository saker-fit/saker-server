import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import SakerCalendarPage from "@/app/(platform)/calendar/_components/SakerCalendarPage";
import {
  loadSakerCalendarData,
  normalizeCalendarView,
} from "@/lib/app-calendar/calendar-data";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";

export const metadata = {
  title: "Calendar",
};

export const dynamic = "force-dynamic";

function firstSearchValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [headerStore, resolvedSearchParams] = await Promise.all([
    headers(),
    searchParams,
  ]);
  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    "/calendar",
  );
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Calendar" nextPath={nextPath} />;
  }

  const view = normalizeCalendarView(firstSearchValue(resolvedSearchParams.view));
  const data = await loadSakerCalendarData({
    user,
    view,
    anchorDate: firstSearchValue(resolvedSearchParams.date),
    selectedDate: firstSearchValue(resolvedSearchParams.selected),
  });

  return <SakerCalendarPage data={data} />;
}
