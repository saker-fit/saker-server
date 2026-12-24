# The saker.fit website for a self-hosted Saker server.
#
# The Saker Community Server kit (sakerpro-android server/community) builds
# this image with its own addresses; see deploy/self-hosted/README.md. The
# addresses are build arguments because Next.js writes NEXT_PUBLIC_ values
# into the browser code when it builds.

FROM node:24-bookworm-slim AS build
WORKDIR /site
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY vendor ./vendor
# Nothing the build needs has an install script, so no package may run one.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .

# The server's public address, for example https://fit.example.com
ARG SAKER_ORIGIN
# The server's public (anon) key. It is public by design: the app has it too.
ARG SAKER_ANON_KEY
# "true" when the server's operator provides the built-in AI with their key.
ARG SAKER_BUILT_IN_AI=false

RUN test -n "$SAKER_ORIGIN" && test -n "$SAKER_ANON_KEY"
ENV NEXT_PUBLIC_SAKER_SELF_HOSTED=true \
    SAKER_STANDALONE_OUTPUT=1 \
    NEXT_PUBLIC_SUPABASE_URL=$SAKER_ORIGIN \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=$SAKER_ANON_KEY \
    NEXT_PUBLIC_SITE_URL=$SAKER_ORIGIN \
    NEXT_PUBLIC_APP_URL=$SAKER_ORIGIN \
    NEXT_PUBLIC_BUILDER_URL=$SAKER_ORIGIN/builder \
    NEXT_PUBLIC_SAKER_API_ORIGIN=$SAKER_ORIGIN \
    NEXT_PUBLIC_SAKER_PRO_ENABLED=$SAKER_BUILT_IN_AI \
    NEXT_PUBLIC_TURNSTILE_SITE_KEY= \
    NEXT_PUBLIC_SAKER_ARENA_ENABLED=false
RUN npm run build \
  && cp -r public .next/standalone/ \
  && mkdir -p .next/standalone/.next \
  && cp -r .next/static .next/standalone/.next/

FROM node:24-bookworm-slim
WORKDIR /site
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=127.0.0.1 \
    PORT=3100
COPY --from=build --chown=node:node /site/.next/standalone ./
USER node
CMD ["node", "server.js"]
