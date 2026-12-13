import type { MetadataRoute } from "next";
import { getBlogPosts } from "@/blog/blogData";
import { getSiteUrl } from "@/lib/site-url";
export default function sitemap(): MetadataRoute.Sitemap {
  const origin = getSiteUrl();
  return ["", "/blog", "/start", "/migrate", "/privacy-policy", "/terms-of-service", "/account-deletion", "/refund-policy", "/support"]
    .map((path) => ({ url: origin + path, changeFrequency: "monthly" as const }))
    .concat(getBlogPosts().map((post) => ({ url: `${origin}/blog/${post.slug}`, changeFrequency: "monthly" as const })));
}
