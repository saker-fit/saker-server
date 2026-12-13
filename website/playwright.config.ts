import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";

const appPort = process.env.HYDRATION_APP_PORT || "3100";
const chromeExecutable =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);

export default defineConfig({
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  testDir: "./tests/hydration",
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${appPort}`,
    // The isolated loopback proxy supplies the real Host header to Next.
    extraHTTPHeaders: { "x-hydration-host": "app" },
    launchOptions: {
      executablePath: chromeExecutable,
    },
    timezoneId: "America/Phoenix",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "node scripts/start-hydration-fixture.mjs",
    reuseExistingServer: false,
    timeout: 300_000,
    url: `http://127.0.0.1:${appPort}/login?next=%2Farena`,
  },
  projects: [
    {
      name: "chromium-desktop",
      testIgnore: /builder-tablet\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } },
    },
    {
      name: "chromium-mobile",
      testIgnore: /builder-tablet\.spec\.ts/,
      use: { ...devices["Pixel 5"] },
    },
    // iPad layouts with touch emulation, run in Chromium (CI installs only
    // Chromium). Only the Builder tablet checks run here.
    {
      name: "ipad-mini-portrait",
      testMatch: /builder-tablet\.spec\.ts/,
      use: { ...devices["iPad Mini"], browserName: "chromium", viewport: { width: 744, height: 1133 } },
    },
    {
      name: "ipad-portrait",
      testMatch: /builder-tablet\.spec\.ts/,
      use: { ...devices["iPad (gen 7)"], browserName: "chromium", viewport: { width: 820, height: 1180 } },
    },
    {
      name: "ipad-landscape",
      testMatch: /builder-tablet\.spec\.ts/,
      use: { ...devices["iPad (gen 7) landscape"], browserName: "chromium", viewport: { width: 1180, height: 820 } },
    },
  ],
});
