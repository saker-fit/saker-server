import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Saker",
    short_name: "Saker",
    description: "Plan and review your training on the web; log it on your phone.",
    start_url: "/",
    display: "standalone",
    background_color: "#0f172a",
    theme_color: "#0f172a",
    icons: [
      { src: "/icon.png", sizes: "192x192", type: "image/png" },
      { src: "/media/web_icon_nobg.png", sizes: "1024x1024", type: "image/png", purpose: "any" },
    ],
  };
}
