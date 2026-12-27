// @vitest-environment node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import sitemap from "@/app/sitemap";
import { CALCULATORS, calculatorPath } from "@/lib/calculators/catalog";
import { CHANGELOG } from "@/lib/changelog";
import { HELP_ARTICLES, HELP_CATEGORIES, findHelpArticle, helpPath, helpPlainText } from "@/lib/help/articles";
import { searchHelp } from "@/lib/help/search";

vi.mock("server-only", () => ({}));

const root = path.resolve(__dirname, "../..");

/** Whether a site path has a page: a folder with a page file, or a data page that exists. */
function routeExists(href: string): boolean {
  const clean = href.split(/[?#]/)[0].replace(/^\//, "");
  if (clean === "") return true;
  const [section, slug, ...rest] = clean.split("/");
  if (section === "help" && slug) return rest.length === 0 && findHelpArticle(slug) !== null;
  if (section === "blog" && slug) return true;
  return ["app", "app/(platform)"].some((base) =>
    ["page.tsx", "route.ts"].some((file) => existsSync(path.join(root, base, clean, file))),
  );
}

function sources(directory: string): string[] {
  return readdirSync(path.join(root, directory), { recursive: true })
    .map((file) => path.join(root, directory, String(file)))
    .filter((file) => /\.tsx?$/.test(file));
}

describe("public pages", () => {
  it("links only to pages that exist", () => {
    const files = [
      ...["app/calculators", "app/help", "app/changelog", "app/self-host", "components/calculators", "components/help", "components/public", "lib/help"].flatMap(sources),
      ...["components/Hero.tsx", "components/Footer.tsx", "components/FreeTools.tsx"].map((file) => path.join(root, file)),
    ];
    const missing = files.flatMap((file) => {
      const code = readFileSync(file, "utf8");
      return [...code.matchAll(/(?:href[=:]\s*\{?|\]\()["'`(]?(\/[^"'`)\s$]*)["'`)]/g)]
        .map((match) => match[1])
        .filter((href) => !href.endsWith("/") && !routeExists(href))
        .map((href) => `${path.relative(root, file)}: ${href}`);
    });
    expect(missing).toEqual([]);
  });

  it("lists every public page in the sitemap once, on saker.fit", () => {
    const urls = sitemap().map((entry) => entry.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) {
      expect(url.startsWith("https://saker.fit")).toBe(true);
      expect(routeExists(url.slice("https://saker.fit".length)), url).toBe(true);
    }
    for (const item of CALCULATORS) expect(urls).toContain(`https://saker.fit${calculatorPath(item.slug)}`);
    for (const article of HELP_ARTICLES) expect(urls).toContain(`https://saker.fit${helpPath(article.slug)}`);
    for (const page of ["/self-host", "/changelog", "/builder", "/migrate/hevy", "/migrate/cronometer"]) expect(urls).toContain(`https://saker.fit${page}`);
  });
});

describe("help center", () => {
  const entries = HELP_ARTICLES.map((article) => ({ ...article, text: helpPlainText(article) }));

  it("has unique articles in every category and no prices", () => {
    expect(new Set(HELP_ARTICLES.map((article) => article.slug)).size).toBe(HELP_ARTICLES.length);
    for (const category of HELP_CATEGORIES) expect(HELP_ARTICLES.some((article) => article.category === category)).toBe(true);
    for (const entry of entries) {
      expect(entry.text).not.toMatch(/\$\d/);
      expect(entry.text).not.toMatch(/\*\*|\]\(/);
    }
  });

  it("finds the article people mean", () => {
    const first = (query: string) => searchHelp(entries, query)[0]?.slug;
    expect(first("forgot password")).toBe("account-and-data");
    expect(first("cancel subscr")).toBe("saker-pro");
    expect(first("garmin")).toBe("health-and-watches");
    expect(first("Barcode")).toBe("log-food");
    expect(searchHelp(entries, "zzzz")).toEqual([]);
    expect(searchHelp(entries, "  ")).toHaveLength(entries.length);
  });
});

describe("help center names what app 1.1.0 shows", () => {
  const text = (slug: string) => helpPlainText(findHelpArticle(slug)!);

  it("says which AI can get Garmin data, as the privacy policy does", () => {
    expect(text("health-and-watches")).not.toContain("never sent to an AI or");
    expect(text("health-and-watches")).toContain("Saker Pro's built-in AI gets it only if you allow Device health");
    expect(text("health-and-watches")).toContain("the activities you record");
  });

  it("uses the app's own labels", () => {
    for (const label of ["No AI", "On this phone", "My ChatGPT or Claude account", "Saker Pro", "My API key"]) expect(text("ai-options")).toContain(label);
    expect(text("calorie-target")).toContain("switch to Targets");
    expect(text("privacy-settings")).toContain("who sees your workouts, routines, food and sleep");
    expect(text("own-server")).toContain("Move to another server");
    expect(text("own-server")).toContain("asks for an invite code");
  });
});

describe("changelog", () => {
  it("runs newest first", () => {
    const months = CHANGELOG.map((entry) => entry.month);
    expect(months).toEqual([...months].sort().reverse());
    expect(months.every((month) => /^\d{4}-\d{2}$/.test(month))).toBe(true);
  });
});
