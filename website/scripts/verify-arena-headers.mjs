const baseUrl = (process.env.ARENA_HEADER_BASE_URL ?? "https://app.saker.fit").replace(
  /\/$/,
  "",
);
const configuredAssetPath = process.env.ARENA_HEADER_ASSET_PATH;

function parseDirectives(policy) {
  return new Map(
    policy.split(";").map((directive) => {
      const [name, ...sources] = directive.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

function requireDirective(policy, directiveName) {
  const sources = parseDirectives(policy).get(directiveName);

  if (!sources) {
    throw new Error(`${directiveName} directive is missing`);
  }

  return sources;
}

function assertIncludes(sources, expected, label) {
  for (const source of expected) {
    if (!sources.includes(source)) {
      throw new Error(`${label} is missing ${source}`);
    }
  }
}

function assertNoWildcard(sources, label) {
  const wildcard = sources.find((source) => source.includes("*"));

  if (wildcard) {
    throw new Error(`${label} must not include wildcard source ${wildcard}`);
  }
}

function assertExactSupabaseOrigins(connectSrc) {
  const exactHttpsOrigin = connectSrc.find((source) =>
    /^https:\/\/[^*./]+\.supabase\.co$/.test(source),
  );
  const exactWebsocketOrigin = connectSrc.find((source) =>
    /^wss:\/\/[^*./]+\.supabase\.co$/.test(source),
  );

  if (!exactHttpsOrigin || !exactWebsocketOrigin) {
    throw new Error(
      "connect-src must include exact Supabase HTTPS and WSS project origins",
    );
  }
}

function assertArenaHeaders(headers, label) {
  const csp = headers.get("content-security-policy");
  const permissionsPolicy = headers.get("permissions-policy");

  if (!csp) {
    throw new Error(`${label} is missing Content-Security-Policy`);
  }

  assertIncludes(requireDirective(csp, "script-src"), ["'self'"], "script-src");
  assertIncludes(
    requireDirective(csp, "style-src"),
    ["'self'", "'unsafe-inline'"],
    "style-src",
  );
  assertIncludes(
    requireDirective(csp, "img-src"),
    ["'self'", "data:", "blob:"],
    "img-src",
  );
  assertIncludes(requireDirective(csp, "font-src"), ["'self'", "data:"], "font-src");

  const connectSrc = requireDirective(csp, "connect-src");
  assertIncludes(connectSrc, ["'self'", "blob:"], "connect-src");
  assertExactSupabaseOrigins(connectSrc);
  assertNoWildcard(connectSrc, "connect-src");

  assertIncludes(
    requireDirective(csp, "worker-src"),
    ["'self'", "blob:"],
    "worker-src",
  );
  assertIncludes(requireDirective(csp, "manifest-src"), ["'self'"], "manifest-src");
  assertIncludes(requireDirective(csp, "frame-ancestors"), ["'none'"], "frame-ancestors");
  assertIncludes(requireDirective(csp, "object-src"), ["'none'"], "object-src");
  assertIncludes(requireDirective(csp, "base-uri"), ["'self'"], "base-uri");
  assertIncludes(requireDirective(csp, "form-action"), ["'self'"], "form-action");

  if (
    permissionsPolicy !==
    "camera=(), microphone=(), geolocation=(), bluetooth=(self)"
  ) {
    throw new Error(`${label} has unexpected Permissions-Policy: ${permissionsPolicy}`);
  }
}

async function head(path) {
  const url = new URL(path, baseUrl);
  const response = await fetch(url, { method: "HEAD" });

  if (!response.ok) {
    throw new Error(`HEAD ${url.href} returned ${response.status}`);
  }

  return response;
}

async function getArenaHtml() {
  const url = new URL("/arena", baseUrl);
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`GET ${url.href} returned ${response.status}`);
  }

  return response.text();
}

function findArenaAssetPath(html) {
  const scriptMatch = html.match(/\b(?:src|href)="([^"]*\/arena\/assets\/[^"]+\.js)"/);
  const assetMatch =
    scriptMatch ?? html.match(/\b(?:src|href)="([^"]*\/arena\/assets\/[^"]+)"/);
  const assetPath = assetMatch?.[1];

  if (!assetPath) {
    throw new Error(
      "Could not discover an /arena/assets/... path. Set ARENA_HEADER_ASSET_PATH.",
    );
  }

  return assetPath;
}

// Arena is hidden unless the deployment was built with
// NEXT_PUBLIC_SAKER_ARENA_ENABLED=true. In that case verify it is unreachable.
if (process.env.NEXT_PUBLIC_SAKER_ARENA_ENABLED !== "true") {
  for (const path of ["/arena", "/arena/assets/index.js"]) {
    const url = new URL(path, baseUrl);
    const response = await fetch(url, { method: "HEAD", redirect: "manual" });
    if (response.status !== 404) {
      throw new Error(`Arena is hidden but HEAD ${url.href} returned ${response.status}`);
    }
  }
  console.log(`Verified Arena is hidden (404) at ${baseUrl}/arena`);
  process.exit(0);
}

const arenaResponse = await head("/arena");
assertArenaHeaders(arenaResponse.headers, "/arena");

const assetPath = configuredAssetPath ?? findArenaAssetPath(await getArenaHtml());
const assetResponse = await head(assetPath);
assertArenaHeaders(assetResponse.headers, assetPath);

console.log(`Verified Arena headers for ${baseUrl}/arena`);
console.log(`Verified Arena headers for ${new URL(assetPath, baseUrl).href}`);
