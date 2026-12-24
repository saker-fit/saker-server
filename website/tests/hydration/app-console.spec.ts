import { expect, test, type Page } from "@playwright/test";
import * as XLSX from "xlsx";

import { addFixtureAuthCookie } from "./auth";
import { attachHydrationConsoleFailures } from "./console";

async function visitWithoutHydrationWarnings(page: Page, url: string) {
  const guard = attachHydrationConsoleFailures(page);
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(500);
  guard.assertNoFailures();
  return response;
}

test.describe("app host hydration", () => {
  test("bounded XLSX parsing completes in the real worker under production CSP", async ({ page }) => {
    const guard = attachHydrationConsoleFailures(page);
    await page.goto("/migrate", { waitUntil: "networkidle" });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["Date", "Meal", "Food Name", "Calories", "Protein (g)", "Carbs (g)", "Fat (g)"],
      ["2026-04-20", "Lunch", "Synthetic fixture meal", 400, 20, 40, 10],
    ]), "Nutrition");
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx", compression: true });
    await page.locator('input[type="file"]').setInputFiles({ name: "fixture.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer });
    await expect(page.getByText("1 rows detected")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("MacroFactor", { exact: true }).first()).toBeVisible();
    guard.assertNoFailures();
  });
  test("public, connection and recovery pages load without runtime or CSP errors", async ({ page }) => {
    const appPort = process.env.HYDRATION_APP_PORT || "3100";
    await page.setExtraHTTPHeaders({ "x-hydration-host": "public" });
    for (const route of ["/", "/blog", "/privacy-policy", "/account-deletion", "/connect-ai", "/auth/confirm-email", "/auth/reset-password?mode=request", "/migrate"]) {
      const response = await visitWithoutHydrationWarnings(page, `http://127.0.0.1:${appPort}${route}`);
      expect(response?.ok(), route).toBe(true);
      await expect(page.locator("body")).not.toBeEmpty();
    }
  });
  test("signed-out app routes render guest shell without hydration warnings", async ({ page }) => {
    for (const route of ["/", "/calendar", "/activities", "/settings"]) {
      const response = await visitWithoutHydrationWarnings(page, route);
      expect(response?.ok(), route).toBe(true);
      await expect(page.getByRole("main").getByRole("link", { name: /^Create account$/ })).toBeVisible();

      const openNavigation = page.getByRole("button", { name: /open navigation/i });
      if (await openNavigation.isVisible()) {
        await openNavigation.click();
      }

      await expect(page.getByText("Guest").first()).toBeVisible();
    }
  });

  test("authenticated app routes do not emit hydration warnings", async ({ baseURL, context, page }) => {
    expect(baseURL).toBeTruthy();
    await addFixtureAuthCookie(context, baseURL!);

    for (const route of ["/", "/dashboard", "/settings#connections", "/body", "/body?range=364", "/food", "/food?date=2026-04-20", "/strength", "/strength/ex-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1?range=all", "/activities/logged-workout/513"]) {
      const response = await visitWithoutHydrationWarnings(page, route);
      expect(response?.ok(), route).toBe(true);
    }
  });

  test("login next route does not emit hydration warnings", async ({ page }) => {
    const response = await visitWithoutHydrationWarnings(page, "/login?next=%2Farena");

    expect(response?.ok()).toBe(true);
    await expect(page.getByRole("heading", { name: /sign in with your saker account/i })).toBeVisible();
  });

  test("arena is hidden by default: /arena is a 404, not the Arena app", async ({ page }) => {
    // The fixture serves an "Arena fixture" page at SAKER_ARENA_ORIGIN; with
    // NEXT_PUBLIC_SAKER_ARENA_ENABLED unset the rewrite must not reach it.
    for (const route of ["/arena", "/arena?mode=free_run"]) {
      const response = await page.goto(route, { waitUntil: "domcontentloaded" });

      expect(response?.status(), route).toBe(404);
      await expect(page.getByText("Arena fixture")).toHaveCount(0);
      expect(response?.headers()["permissions-policy"] ?? "", route).not.toContain("bluetooth=(self)");
    }
  });

  test("signed-out dashboard offers no Arena entry points", async ({ page }) => {
    const response = await visitWithoutHydrationWarnings(page, "/dashboard");

    expect(response?.ok()).toBe(true);
    await expect(page.locator('a[href^="/arena"]')).toHaveCount(0);
    await expect(page.getByText(/Try Arena as Guest/i)).toHaveCount(0);
  });

  test("builder host does not emit hydration warnings", async ({ page }) => {
    const appPort = process.env.HYDRATION_APP_PORT || "3100";
    await page.setExtraHTTPHeaders({ "x-hydration-host": "builder" });
    const response = await visitWithoutHydrationWarnings(
      page,
      `http://127.0.0.1:${appPort}/builder`,
    );

    expect(response?.ok()).toBe(true);
  });
});
