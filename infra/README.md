# PACTERRA infrastructure (local/production-grade)

Optional, env-gated: the demo runs fully without any of this (SQLite,
in-memory rate limiter, outbox-only events, HTTP dispatch tick). Each
service activates only when its env var is set.

| Service  | Env var            | Activates                                      |
|----------|--------------------|------------------------------------------------|
| Postgres | `DATABASE_URL=postgresql://…` (with `prisma/schema.postgres.prisma` synced) | Prisma provider switch |
| Redis    | `REDIS_URL=redis://127.0.0.1:6379` | Distributed rate limiting (fail-open to memory) |
| NATS     | `NATS_URL=nats://127.0.0.1:4222` | JetStream publish of domain events (`pacterra.events.*`) |
| Temporal | `TEMPORAL_ADDRESS=localhost:7233` | Worker loops in `apps/worker` (webhook dispatch + settlement confirmation) |
| MinIO (S3) | `S3_ENDPOINT=http://127.0.0.1:9000` + `S3_BUCKET=pacterra-documents` + dev credentials | S3-compatible document storage for evidence/commercial documents (bucket auto-created by `minio-init`) |

```bash
docker compose -f infra/docker-compose.yml up -d
node scripts/sync-postgres-schema.mjs   # regenerate postgres schema after schema edits
```

Postgres ports are mapped to `127.0.0.1:54329` to avoid clashing with a host
Postgres on 5432. Credentials here are local-dev only — production uses
managed services with real secrets.
