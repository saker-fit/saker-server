import type { MetadataRoute } from "next";
import { getSiteUrl } from "@/lib/site-url";
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/ops", "/login", "/auth/", "/onboarding", "/connect-ai", "/mcp", "/settings", "/assistant", "/dashboard", "/calendar", "/activities", "/performance", "/progression", "/body", "/food", "/strength", "/imports", "/trends", "/delete-account", "/arena", "/pro"] }, sitemap: `${getSiteUrl()}/sitemap.xml` };
}
