ARG NODE_IMAGE=node:22-alpine

# Stage 1: Build static Next.js console bundle (web/out)
FROM ${NODE_IMAGE} AS web-builder
WORKDIR /app/web

RUN corepack enable && corepack prepare pnpm@10.6.5 --activate

COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY web ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm run build

# Stage 2: Build TypeScript ESM gateway output
FROM ${NODE_IMAGE} AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.6.5 --activate

COPY package.json pnpm-lock.yaml tsconfig.json ./
RUN pnpm install --frozen-lockfile

COPY src ./src
RUN pnpm run build

# Stage 3: Minimal single-process production runtime (Gateway API + Static Next.js Dashboard)
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

RUN corepack enable && corepack prepare pnpm@10.6.5 --activate

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile && pnpm store prune

COPY --from=builder /app/dist ./dist
COPY --from=web-builder /app/web/out ./dist/public
COPY migrations ./migrations
COPY eval ./eval

RUN mkdir -p /app/.artifacts && chown -R node:node /app
USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "node dist/db/migrate.js && exec node dist/index.js"]
