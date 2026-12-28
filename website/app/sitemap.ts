import type { MetadataRoute } from "next";

import { getBlogPosts } from "@/blog/blogData";
import { CALCULATORS, calculatorPath } from "@/lib/calculators/catalog";
import { HELP_ARTICLES, helpPath } from "@/lib/help/articles";
import { getSiteUrl } from "@/lib/site-url";

const PAGES = [
  "", "/builder", "/get-app", "/start", "/blog", "/changelog", "/self-host",
  "/migrate", "/migrate/hevy", "/migrate/strong", "/migrate/macrofactor",
  "/migrate/fitnotes", "/migrate/cronometer", "/migrate/myfitnesspal",
  "/calculators", "/help", "/support",
  "/privacy-policy", "/terms-of-service", "/account-deletion", "/refund-policy",
];

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = getSiteUrl();
  return [
    ...PAGES,
    ...CALCULATORS.map((item) => calculatorPath(item.slug)),
    ...HELP_ARTICLES.map((article) => helpPath(article.slug)),
    ...getBlogPosts().map((post) => `/blog/${post.slug}`),
  ].map((path) => ({ url: origin + path, changeFrequency: "monthly" as const }));
}
