/**
 * The site-wide link-preview image (app/opengraph-image.png and
 * app/twitter-image.png, made by scripts/generate-og-image.mjs). Next.js adds
 * it to every page from the root segment, but a page whose metadata sets its
 * own `openGraph` or `twitter` object replaces the inherited image, so those
 * pages name it here. Keep the alt text in step with the .alt.txt files.
 */
const alt =
  "Saker falcon logo beside the text: Saker, training for hybrid athletes. Log sessions on your phone, plan and review on the web. saker.fit";

export const SITE_OPEN_GRAPH_IMAGE = { url: "/opengraph-image.png", width: 1200, height: 630, type: "image/png", alt } as const;
export const SITE_TWITTER_IMAGE = { url: "/twitter-image.png", width: 1200, height: 630, type: "image/png", alt } as const;
