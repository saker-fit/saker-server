import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { addFixtureAuthCookie } from "./auth";

// The Builder toolbar must stay on one row on desktop widths, with the app
// sidebar collapsed or expanded. It gives up group labels, then secondary
// labels, then all but Export and Send to Device, before it would wrap.

const WIDTHS = [1024, 1280, 1440, 1600, 1920, 2560];

// Desktop widths only; the phone project emulates a touch device at its own size.
// The phone check at the end of this file runs only in the phone project.
test.beforeEach(({}, testInfo) => {
  if (testInfo.title.startsWith("phone:")) {
    test.skip(testInfo.project.name !== "chromium-mobile", "phone only");
    return;
  }
  test.skip(testInfo.project.name !== "chromium-desktop", "desktop widths only");
});

async function setSidebar(context: BrowserContext, baseURL: string, collapsed: boolean) {
  await context.addCookies([{ name: "saker-platform.sidebar-collapsed.v1", value: String(collapsed), url: baseURL }]);
}

async function toolbarRows(page: Page) {
  const bar = page.locator(".builder-command-bar");
  await expect(bar.getByRole("button", { name: "Export", exact: true })).toBeVisible();
  // Signed in, every action is there: wait for Load Plan, which appears once the session is known.
  await expect(bar.getByRole("button", { name: "Load Plan" })).toBeVisible();
  return bar.evaluate((element) => {
    const buttons = [...element.querySelectorAll<HTMLElement>(".builder-plan-action")].filter((button) => button.offsetParent !== null);
    const tops = new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
    return { rows: tops.size, overflow: element.scrollWidth - element.clientWidth };
  });
}

for (const collapsed of [true, false]) {
  test(`toolbar stays on one row from 1024 to 2560px, sidebar ${collapsed ? "collapsed" : "expanded"}`, async ({ baseURL, context, page }) => {
    expect(baseURL).toBeTruthy();
    await addFixtureAuthCookie(context, baseURL!);
    await setSidebar(context, baseURL!, collapsed);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/builder", { waitUntil: "domcontentloaded" });
      const { rows, overflow } = await toolbarRows(page);
      expect(rows, `rows at ${width}px`).toBe(1);
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

test("icon-only toolbar actions keep their accessible names", async ({ baseURL, context, page }) => {
  expect(baseURL).toBeTruthy();
  await addFixtureAuthCookie(context, baseURL!);
  await setSidebar(context, baseURL!, false);
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("/builder", { waitUntil: "domcontentloaded" });
  const bar = page.locator(".builder-command-bar");
  for (const name of ["Import", "AI Generate", "Load Plan", "Export Athlete Profile", "Send to Device", "Focus Mode", "Settings"]) {
    await expect(bar.getByRole("button", { name, exact: true })).toBeVisible();
  }
});

// On a phone the toolbar and plan fields sit above the planner and never scroll
// away, so they must leave most of the screen to the planner.
test("phone: toolbar stays compact and the planner is visible", async ({ baseURL, context, page }) => {
  expect(baseURL).toBeTruthy();
  await addFixtureAuthCookie(context, baseURL!);
  await page.goto("/builder", { waitUntil: "domcontentloaded" });
  const bar = page.locator(".builder-command-bar");
  await expect(bar.getByRole("button", { name: "Load Plan" })).toBeVisible();
  // Every action is still reachable, by name.
  for (const name of ["Import", "AI Generate", "Load Plan", "Export", "Send to Device", "Settings"]) {
    await expect(bar.getByRole("button", { name, exact: true })).toBeVisible();
  }
  const barBox = await bar.boundingBox();
  expect(barBox!.height, "toolbar height").toBeLessThanOrEqual(130);

  await page.getByRole("button", { name: /start with a blank plan/i }).evaluate((button: HTMLElement) => button.click());
  const day = page.locator('[data-planner-day="1"]');
  await expect(day).toBeVisible();
  const viewportHeight = await page.evaluate(() => window.innerHeight);
  const dayBox = await day.boundingBox();
  expect(dayBox!.y, "first planner day starts in the top 70% of the screen").toBeLessThan(viewportHeight * 0.7);
});

test("phone: the navigation menu covers the Builder header", async ({ baseURL, context, page }) => {
  expect(baseURL).toBeTruthy();
  await addFixtureAuthCookie(context, baseURL!);
  await page.goto("/builder", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".builder-command-bar").getByRole("button", { name: "Load Plan" })).toBeVisible();
  await page.getByRole("button", { name: /open navigation/i }).first().click();
  const drawer = page.getByRole("dialog", { name: "Platform navigation" });
  await expect(drawer).toBeVisible();
  // The point under the Builder toolbar, inside the open menu, must belong to the menu.
  const onTop = await page.evaluate(() => {
    const bar = document.querySelector(".builder-command-bar")!.getBoundingClientRect();
    const element = document.elementFromPoint(bar.left + 30, bar.top + 20);
    return Boolean(element?.closest('[aria-label="Platform navigation"]'));
  });
  expect(onTop).toBe(true);
});

test("phone: the Builder header hides while the planner scrolls down and returns on scroll up", async ({ baseURL, context, page }) => {
  expect(baseURL).toBeTruthy();
  await addFixtureAuthCookie(context, baseURL!);
  await page.goto("/builder", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /start with a blank plan/i }).evaluate((button: HTMLElement) => button.click());
  await expect(page.locator('[data-planner-day="1"]')).toBeVisible();
  const planner = page.locator("[data-builder-planner-scroll]");
  const bar = page.locator(".builder-command-bar");
  for (let step = 0; step < 6; step += 1) {
    await planner.evaluate((element) => { element.scrollTop += 120; });
    await page.waitForTimeout(100);
  }
  await expect(bar).toBeHidden();
  await page.waitForTimeout(400);
  for (let step = 0; step < 3; step += 1) {
    await planner.evaluate((element) => { element.scrollTop -= 40; });
    await page.waitForTimeout(100);
  }
  await expect(bar).toBeVisible();
});

test("phone: the Builder header returns after a quick scroll back to the top", async ({ baseURL, context, page }) => {
  expect(baseURL).toBeTruthy();
  await addFixtureAuthCookie(context, baseURL!);
  await page.goto("/builder", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /start with a blank plan/i }).evaluate((button: HTMLElement) => button.click());
  await expect(page.locator('[data-planner-day="1"]')).toBeVisible();
  const planner = page.locator("[data-builder-planner-scroll]");
  const bar = page.locator(".builder-command-bar");
  // Scroll down until the header hides, then go straight back to the top
  // inside the pause that follows hiding it.
  for (let step = 0; step < 12 && (await bar.isVisible()); step += 1) {
    await planner.evaluate((element) => { element.scrollTop += 60; });
    await page.waitForTimeout(30);
  }
  await expect(bar).toBeHidden();
  await planner.evaluate((element) => { element.scrollTop = 0; });
  await expect(bar).toBeVisible();
});
