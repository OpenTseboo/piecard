# One image for web and realtime; only the command differs (see docker-compose.selfhost.yml).
FROM node:24-alpine AS base
RUN npm i -g pnpm@12.26.0
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter web build

# ponytail: no output:"standalone". migrate.ts, the piecard CLI and realtime need their own modules;
# `pnpm install --prod` covers all three at the cost of a bigger image.
FROM base AS runtime
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/realtime/package.json apps/realtime/
RUN pnpm install --frozen-lockfile --prod && pnpm store prune
COPY apps ./apps
COPY --from=build --chown=node:node /app/apps/web/.next ./apps/web/.next
# Attachments volume; a fresh named volume takes over this owner.
RUN mkdir -p /data/uploads && chown node:node /data/uploads
USER node
WORKDIR /app/apps/web
EXPOSE 3000 3001
CMD ["sh", "-c", "node scripts/migrate.ts && exec node_modules/.bin/next start"]
