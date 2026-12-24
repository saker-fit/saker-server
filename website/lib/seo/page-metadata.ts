import type { Metadata } from "next";

import { SITE_OPEN_GRAPH_IMAGE, SITE_TWITTER_IMAGE } from "@/lib/site-preview-image";
import { getSiteUrl } from "@/lib/site-url";

type PublicPage = {
  /** Path on saker.fit, starting with "/". The canonical address, whichever host served the page. */
  path: string;
  /** Shown before " | Saker", unless `fullTitle` is set. */
  title: string;
  description: string;
  /** Use the title exactly as written, without " | Saker". */
  fullTitle?: boolean;
};

/**
 * Title, description, canonical address and link preview for a public page.
 * app.saker.fit serves the same routes, so every public page names its
 * saker.fit address as the one to index.
 */
export function publicPageMetadata({ path, title, description, fullTitle = false }: PublicPage): Metadata {
  const url = `${getSiteUrl()}${path === "/" ? "" : path}`;
  return {
    title: fullTitle ? { absolute: title } : title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", siteName: "Saker", title, description, url, images: [SITE_OPEN_GRAPH_IMAGE] },
    twitter: { card: "summary_large_image", title, description, images: [SITE_TWITTER_IMAGE] },
  };
}
