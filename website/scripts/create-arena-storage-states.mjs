#!/usr/bin/env node

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const CONFIRM_VALUE = "arena-live-qa";
const REQUIRED_ENV = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "QA_ARENA_A_EMAIL",
  "QA_ARENA_B_EMAIL",
];

const accounts = [
  {
    label: "A",
    emailEnv: "QA_ARENA_A_EMAIL",
    stateEnv: "QA_ARENA_A_STORAGE_STATE",
    defaultStatePath: ".auth/arena-a.json",
  },
  {
    label: "B",
    emailEnv: "QA_ARENA_B_EMAIL",
    stateEnv: "QA_ARENA_B_STORAGE_STATE",
    defaultStatePath: ".auth/arena-b.json",
  },
];

function fail(message) {
  throw new Error(message);
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    fail(`Missing required env ${name}`);
  }
  return value;
}

function validateEnvironment() {
  if (typeof window !== "undefined") {
    fail("This storage-state helper must run in Node, never in a browser.");
  }

  if (process.env.SAKER_QA_SEED_CONFIRM !== CONFIRM_VALUE) {
    fail(`Refusing to run. Set SAKER_QA_SEED_CONFIRM=${CONFIRM_VALUE}.`);
  }

  return Object.fromEntries(REQUIRED_ENV.map((name) => [name, requiredEnv(name)]));
}

function normalizeBaseUrl(value) {
  return value.replace(/\/+$/, "");
}

function createAdminClient(env) {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

function actionLinkFromResponse(data) {
  return data?.properties?.action_link ?? data?.action_link ?? null;
}

async function createMagicLink(admin, email, redirectTo) {
  const response = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
    options: {
      redirectTo,
    },
  });

  if (response.error) {
    fail(`Could not create QA magic link: ${response.error.message}`);
  }

  const actionLink = actionLinkFromResponse(response.data);
  if (!actionLink) {
    fail("Supabase did not return an action link for the QA storage-state flow.");
  }

  return actionLink;
}

function safePathname(value) {
  try {
    return new URL(value).pathname || "/";
  } catch {
    return "unknown";
  }
}

async function saveStorageStateForAccount(input) {
  const actionLink = await createMagicLink(input.admin, input.email, input.redirectTo);
  const context = await input.browser.newContext();
  const page = await context.newPage();

  await page.goto(actionLink, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(2_000);

  const pathOnApp = safePathname(page.url());
  if (pathOnApp !== "/arena" && !pathOnApp.startsWith("/arena/")) {
    console.warn(`account_${input.label}=redirect_path:${pathOnApp}`);
  }

  await mkdir(path.dirname(input.statePath), { recursive: true });
  await context.storageState({ path: input.statePath });
  await context.close();

  console.log(`account_${input.label}=storage_state:${input.statePath}`);
}

async function main() {
  const env = validateEnvironment();
  const admin = createAdminClient(env);
  const appUrl = normalizeBaseUrl(process.env.ARENA_QA_APP_URL?.trim() || "https://app.saker.fit");
  const redirectTo = `${appUrl}/arena`;
  const headless = process.env.PLAYWRIGHT_HEADLESS !== "0";
  const browser = await chromium.launch({ headless });

  try {
    for (const account of accounts) {
      await saveStorageStateForAccount({
        admin,
        browser,
        label: account.label,
        email: env[account.emailEnv],
        redirectTo,
        statePath: process.env[account.stateEnv]?.trim() || account.defaultStatePath,
      });
    }
  } finally {
    await browser.close();
  }

  console.log("Arena QA storage states complete");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
