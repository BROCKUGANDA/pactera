# PACTERRA — production image (Next.js + Prisma/SQLite volume)
FROM node:22-bookworm-slim AS deps
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
# Schema must precede `npm ci`: the postinstall hook runs `prisma generate`.
COPY prisma ./prisma
RUN npm ci

FROM node:22-bookworm-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time-only dummy secrets (config validates presence at import during
# prerender). Real values come from the runtime env_file — never baked in.
ENV DATA_ENCRYPTION_KEY=build-dummy-data-encryption-key-32chars \
    WORKER_TOKEN=build-dummy-worker-token-32chars-min \
    DATABASE_URL=file:./db/custom.db
RUN npm run build

FROM node:22-bookworm-slim AS runner
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=builder /app ./
EXPOSE 3000
# DATABASE_URL points at the /data volume (see deploy/docker-compose.yml).
CMD ["sh", "-c", "npx prisma db push --skip-generate && exec npx next start -p ${PORT:-3000} -H 0.0.0.0"]
