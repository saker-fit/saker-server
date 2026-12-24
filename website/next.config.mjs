import {
  API_RESOURCE_HEADERS,
  DEFAULT_ARENA_ORIGIN,
  OPENER_ISOLATED_SOURCES,
  OPENER_ISOLATION_HEADERS,
  buildArenaContentSecurityPolicy,
  buildStaticSecurityHeaders,
} from "./lib/security/policy.mjs";
import { isArenaEnabled } from "./lib/arena/feature.mjs";

const arenaOrigin =
  process.env.SAKER_ARENA_ORIGIN?.replace(/\/$/, "") ||
  DEFAULT_ARENA_ORIGIN;
const profileAvatarActionBodySizeLimit = "5mb";

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  // A self-hosted server's website runs in its own container
  // (deploy/self-hosted/Dockerfile) from the standalone build.
  ...(process.env.SAKER_STANDALONE_OUTPUT === "1" ? { output: "standalone" } : {}),
  allowedDevOrigins: ["app.saker.fit", "builder.saker.fit"],
  trailingSlash: false,
  experimental: {
    serverActions: {
      bodySizeLimit: profileAvatarActionBodySizeLimit,
    },
  },
  async redirects() {
    return [
      // saker.pro is another name for the same site. Served as a second copy,
      // its pages' saker.fit images are blocked by the CSP (img-src allows the
      // page's own origin), so send every path to saker.fit instead.
      ...["saker\\.pro", "www\\.saker\\.pro"].map((host) => ({
        source: "/:path*",
        has: [{ type: "host", value: host }],
        destination: "https://saker.fit/:path*",
        permanent: true,
      })),
      {
        source: "/",
        has: [
          {
            type: "host",
            value: "builder\\.saker\\.fit",
          },
        ],
        destination: "https://app.saker.fit/builder",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    // Arena is hidden unless NEXT_PUBLIC_SAKER_ARENA_ENABLED=true. Without the
    // rewrite there is no /arena route, so it 404s.
    if (!isArenaEnabled()) {
      return { beforeFiles: [] };
    }

    return {
      beforeFiles: [
        {
          source: "/arena",
          destination: `${arenaOrigin}/arena`,
        },
        {
          source: "/arena/:path*",
          destination: `${arenaOrigin}/arena/:path*`,
        },
      ],
    };
  },
  async headers() {
    const isProduction = process.env.NODE_ENV === "production";
    const securityHeaders = buildStaticSecurityHeaders({ isProduction });
    const arenaSecurityHeaders = [
      ...buildStaticSecurityHeaders({ isProduction, allowBluetooth: true }),
      {
        key: "Content-Security-Policy",
        value: buildArenaContentSecurityPolicy({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          isProduction,
          arenaOrigin,
          arenaRealtimeOrigin: process.env.SAKER_ARENA_REALTIME_ORIGIN,
        }),
      },
    ];

    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      // API responses are read only by this site's own pages; no other origin
      // may load them as a resource (image, script, no-cors fetch).
      {
        source: "/api/:path*",
        headers: [...API_RESOURCE_HEADERS],
      },
      ...OPENER_ISOLATED_SOURCES.map((source) => ({ source, headers: [...OPENER_ISOLATION_HEADERS] })),
      ...(isArenaEnabled()
        ? [
            {
              source: "/arena",
              headers: arenaSecurityHeaders,
            },
            {
              source: "/arena/:path*",
              headers: arenaSecurityHeaders,
            },
          ]
        : []),
      // Link-preview images are static, public and content-hashed in the
      // og:image URL, so crawlers and browsers may keep them for a day.
      {
        source: "/:image(opengraph-image|twitter-image).png",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        source: "/.well-known/apple-app-site-association",
        headers: [
          { key: "Content-Type", value: "application/json" },
          { key: "Cache-Control", value: "public, max-age=300" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      {
        source: "/.well-known/assetlinks.json",
        headers: [
          { key: "Content-Type", value: "application/json" },
          { key: "Cache-Control", value: "public, max-age=300" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
