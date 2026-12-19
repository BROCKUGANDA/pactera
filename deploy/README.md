# PACTERRA — VPS deployment runbook (Hetzner + Cloudflare Tunnel)

Live target: **https://pactera.aiazimara.com** (Cloudflare Tunnel `pactera` →
this stack's `app:3000`; no inbound ports on the VPS).

## First deploy

```bash
git clone https://github.com/BROCKUGANDA/pactera.git
cd pactera/deploy
cp .env.example .env   # fill SESSION_SECRET / DATA_ENCRYPTION_KEY / WORKER_TOKEN
                       # (openssl rand -hex 32) and CF_TUNNEL_TOKEN (CF dashboard:
                       # Zero Trust → Networks → Tunnels → pactera → Install connector)
docker compose up -d --build
docker compose exec app npm run db:seed   # demo ecosystem, friendbot-funded testnet accounts
```

Verify:

```bash
curl -s https://pactera.aiazimara.com/api/v1/public/health | head -c 300
docker compose exec app npm run demo      # optional: full journey, writes evidence into container
```

Demo login: `amina@heliosgrid.demo` / `pacterra-demo-2026`
(buyer) · `kofi@afrisolar.demo` (supplier) · `nadia@meridianinspect.demo` (verifier).

## Paid-API sidecar (optional profile)

```bash
docker compose --profile paid up -d
docker compose logs -f paid-api   # first boot provisions testnet accounts; prints payer address
```

Fund the payer with testnet USDC at https://faucet.circle.com (Stellar testnet),
then set `PAID_API_URL=http://paid-api:4310` in `deploy/.env` (plus the
`PAID_API_INTERNAL_SECRET` from the sidecar's persisted `/state/.env`) and
`docker compose up -d app`. AgentOS purchases then settle via x402/MPP.

The sidecar also needs a main-app credential (`MAIN_API_KEY`, scope
`intelligence.read`) for its paid-data bridge (`MAIN_API_URL` is baked into
the compose service as `http://app:3000`): create one as an organization
admin (Network → API credentials) and store it in the sidecar's `/state/.env`
as `MAIN_API_KEY=pt_test_…`, then recreate the sidecar. The sidecar
self-heals (process restart) if its in-process x402 facilitator degrades
after repeated settlements.

## Soroban rail activation (optional)

Deployed testnet contract IDs are prefilled in `.env.example`. The soroban
executor additionally needs the contract-admin (operator) secret in DevVault
under ref `soroban-operator` — it is **not** created by `db:seed`. Provision
it machine-to-machine (secret never printed or logged):

```bash
~/.stellar-cli/stellar.exe keys secret pacterra-operator | \
  ssh <vps> 'OPSECRET=$(cat); cd pactera/deploy && \
  docker compose exec -T -e STELLAR_OPERATOR_SECRET="$OPSECRET" app \
  npx tsx scripts/store-operator-key.ts'
```

Then set `SETTLEMENT_EXECUTOR=soroban` + `PACTERRA_WASM_DIR=/app/contracts/wasm`
in `deploy/.env` and recreate `app`. (Live on the Hetzner deployment since
2026-12-16; `npm run demo` inside the app container verifies the full rail.)

## Document storage (MinIO)

The stack ships a MinIO service (`pacterra-minio` volume) with a one-shot
`minio-init` container that creates the `pacterra-documents` bucket. Set in
`deploy/.env`:

```bash
MINIO_ROOT_USER=<openssl rand -hex 12>
MINIO_ROOT_PASSWORD=<openssl rand -hex 24>
S3_ACCESS_KEY_ID=<same as MINIO_ROOT_USER>
S3_SECRET_ACCESS_KEY=<same as MINIO_ROOT_PASSWORD>
```

`S3_ENDPOINT=http://minio:9000` is preconfigured for the compose network.
Evidence documents are then stored in MinIO (bytes never in the database) and
downloaded via presigned URLs. Without these variables the app falls back to
the local filesystem driver inside the `pacterra-data` volume.

Verify: `docker compose logs minio-init` shows `bucket ready`, and
`docker compose exec app npm run verify:deployment` passes.

## Updates

```bash
cd pactera && git pull
cd deploy && docker compose up -d --build
```

The app container runs `prisma db push` on every start (idempotent); the SQLite
database lives in the `pactera-data` volume (`/data/custom.db`).

## Notes

- The app also binds `127.0.0.1:3101` on the host for tunnel-independent SSH diagnostics.
- Postgres path: swap `DATABASE_URL` for the generated `prisma/schema.postgres.prisma`
  (`scripts/sync-postgres-schema.mjs`) per `docs/ENVIRONMENT.md`; the tested demo
  path is SQLite.
- TLS terminates at Cloudflare (zone Full strict on the tunnel hostname routing);
  the app container speaks plain HTTP on the private compose network only.
