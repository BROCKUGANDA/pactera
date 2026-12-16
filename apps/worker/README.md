# PACTERRA Worker (Temporal)

Durable scheduling for two loops that must never depend on a page being open:

- **Webhook dispatch** — POSTs held deliveries with HMAC signatures (bounded batches, retry ceilings and dead-lettering live in the main app).
- **Settlement confirmation polling** — observes SUBMITTED/PENDING instructions on-chain and finalizes confirmations. Submission alone never marks money moved.

Activities are thin HTTP calls to worker-token-guarded main-app endpoints
(`/api/v1/webhooks/dispatch`, `/api/v1/internal/poll-instructions`), so all
financial logic stays in the Next.js domain layer.

## Run

```bash
# 1. Temporal dev server (separate download: https://temporal.download)
temporal server start-dev

# 2. Worker (own package; stays out of the main app's dependency graph)
npm --prefix apps/worker install
MAIN_API_URL=http://localhost:3000 WORKER_TOKEN=<same as main .env> \
  npm --prefix apps/worker run dev
```

Without Temporal the platform still works: the same endpoints can be ticked
by any scheduler/cron with the worker token. Temporal adds durability
(restart-safe schedules, retries with backoff) rather than new behavior.
