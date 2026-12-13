import { expect, test, type Page } from "@playwright/test";

// Runs only in the iPad projects (see playwright.config.ts). These use touch
// emulation, so `(pointer: coarse)` matches as it does on a real iPad.

async function openBlankPlan(page: Page) {
  await page.goto("/builder", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /start with a blank plan/i }).click();
  await expect(page.locator('[data-planner-day="1"]')).toBeVisible();
}

test.describe("Builder on iPad", () => {
  test("fits the screen: no page overflow, toolbox starts collapsed, every day of the week is visible", async ({ page }) => {
    await openBlankPlan(page);

    const layout = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);

    const viewportWidth = layout.innerWidth;
    if (viewportWidth < 1024) {
      await expect(page.getByRole("button", { name: "Expand builder toolbox" })).toBeVisible();
    }

    for (let day = 1; day <= 7; day += 1) {
      const box = await page.locator(`[data-planner-day="${day}"]`).boundingBox();
      expect(box, `day ${day}`).not.toBeNull();
      expect(box!.x, `day ${day} left edge`).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, `day ${day} right edge`).toBeLessThanOrEqual(viewportWidth + 1);
    }
  });

  test("the open toolbox overlays the planner and closes from its backdrop", async ({ page }) => {
    await openBlankPlan(page);
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    test.skip(viewportWidth >= 1024, "the toolbox is an in-flow column at this width");

    const dayBefore = await page.locator('[data-planner-day="1"]').boundingBox();
    await page.getByRole("button", { name: "Expand builder toolbox" }).click();
    await expect(page.getByRole("complementary", { name: "Builder toolbox" })).toBeVisible();
    const dayDuring = await page.locator('[data-planner-day="1"]').boundingBox();
    expect(dayDuring?.x).toBe(dayBefore?.x);

    await page.getByRole("button", { name: "Close builder toolbox" }).click({ position: { x: viewportWidth - 20, y: 400 } });
    await expect(page.getByRole("button", { name: "Expand builder toolbox" })).toBeVisible();
  });

  test("tapping days selects them and the day toolbar fits on screen", async ({ page }) => {
    await openBlankPlan(page);

    await page.locator('[data-planner-day="3"]').tap();
    const toolbar = page.getByRole("toolbar", { name: "Selected days" });
    await expect(toolbar).toBeVisible();
    await expect(toolbar).toContainText("1 day");

    await page.locator('[data-planner-day="4"]').tap();
    await expect(toolbar).toContainText("2 days");

    await page.waitForTimeout(300); // let the slide-up animation finish
    const box = await toolbar.boundingBox();
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewportWidth + 1);
    await expect(toolbar.getByRole("button", { name: /change .* color/i }).first()).toBeVisible();

    await page.locator('[data-planner-day="4"]').tap();
    await expect(toolbar).toContainText("1 day");
  });

  test("a session can be added by tap, edited, moved to another day and deleted", async ({ page }) => {
    await openBlankPlan(page);

    await page.getByRole("button", { name: /^Add (or drag )?.* (template )?to selected day or Day 1$/ }).first().click();
    const card = page.locator('[data-planner-day="1"] [data-session-card]').first();
    await expect(card).toBeVisible();

    // On touch the whole card opens the editor; delete lives there, behind a confirmation.
    await expect(card.getByRole("button", { name: /^Delete / })).toBeHidden();

    await card.click();
    const editor = page.getByRole("dialog", { name: "Edit Session" });
    await expect(editor).toBeVisible();

    await editor.getByLabel("Day", { exact: true }).selectOption("5");
    await expect(editor.getByRole("heading", { name: /Day 5/ })).toBeVisible();

    const deleteButton = editor.getByRole("button", { name: "Delete Session" });
    await deleteButton.scrollIntoViewIfNeeded();
    await expect(deleteButton).toBeInViewport();
    await deleteButton.click();
    await page.getByRole("dialog", { name: "Delete session?" }).getByRole("button", { name: "Delete session", exact: true }).click();

    await expect(editor).toBeHidden();
    await expect(page.locator("[data-session-card]")).toHaveCount(0);
  });
});
