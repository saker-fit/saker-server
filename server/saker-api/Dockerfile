# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e

FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS builder

ENV PNPM_HOME=/opt/pnpm
ENV PATH=${PNPM_HOME}:${PATH}

WORKDIR /app

RUN corepack enable \
    && corepack prepare pnpm@11.19.0 --activate \
    && test "$(pnpm --version)" = "11.19.0"

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY client/src ./client/src
COPY client/tsconfig.json ./client/tsconfig.json

RUN pnpm run build \
    && pnpm prune --prod

FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS runtime

ENV NODE_ENV=production
ENV SAKER_API_HOST=0.0.0.0
ENV SAKER_API_PORT=3000

WORKDIR /app

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const port=process.env.SAKER_API_PORT||'3000';fetch('http://127.0.0.1:'+port+'/healthz',{signal:AbortSignal.timeout(2500)}).then((response)=>process.exit(response.ok?0:1)).catch(()=>process.exit(1))"]

STOPSIGNAL SIGTERM

CMD ["node", "dist/src/index.js"]
