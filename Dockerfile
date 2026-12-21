# On-prem image: the same app as the hosted deployment, as a standalone Node server.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npx next build

FROM node:22-bookworm-slim AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN useradd --system --uid 1001 starr && mkdir -p /data/claims && chown starr /data/claims
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
# Migrations run at start-up, before the server takes traffic.
COPY --from=build /app/db ./db
COPY --from=build /app/scripts/docker-migrate.mjs ./scripts/docker-migrate.mjs
# The standalone server bundles its own copy; the start-up migration needs the package on disk (it has no deps).
COPY --from=deps /app/node_modules/postgres ./node_modules/postgres
USER starr
EXPOSE 3000
CMD ["sh", "-c", "node scripts/docker-migrate.mjs && node server.js"]
