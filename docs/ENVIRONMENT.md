# Environment Variables

Copy `.env.example` → `.env` and adjust. Everything defaults to Stellar **testnet**.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | Runtime mode |
| `APP_URL` | no | `http://localhost:3000` | Used for session cookie `secure` flag decisions |
| `SESSION_SECRET` | **yes** | — (must be ≥16 chars) | HMAC key for session/audit crypto. Generate: `openssl rand -hex 32` |
| `DATA_ENCRYPTION_KEY` | **yes** | — | AES-256-GCM key for DevVault (testnet key custody only) |
| `DATABASE_URL` | **yes** | `file:./db/custom.db` | SQLite in development. Production: `postgresql://user:pass@host:5432/pacterra` (schema is Postgres-compatible) |
| `STELLAR_NETWORK` | no | `testnet` | `testnet` \| `mainnet`. Mainnet additionally requires `PRODUCTION_REVIEW_ACK=true` (see below) |
| `STELLAR_HORIZON_URL` | no | `https://horizon-testnet.stellar.org` | Horizon adapter endpoint |
| `STELLAR_SOROBAN_RPC_URL` | no | `https://soroban-testnet.stellar.org` | Soroban RPC adapter endpoint |
| `STELLAR_NETWORK_PASSPHRASE` | no | `Test SDF Network ; September 2015` | Must match the selected network |
| `SETTLEMENT_EXECUTOR` | no | `native-escrow` | `native-escrow` (real testnet XLM escrow rail, active) or `soroban` (activates the Escrow Vault contract — requires deployment first) |
| `SOROBAN_ESCROW_CONTRACT_ID` | no | empty | Deployed Escrow Vault contract id (see `contracts/README.md`) |
| `SOROBAN_AGREEMENT_REGISTRY_ID` | no | empty | Deployed Agreement Registry id |
| `SOROBAN_EVIDENCE_REGISTRY_ID` | no | empty | Deployed Evidence Registry id |
| `ENABLE_FRIENDBOT_FUNDING` | no | `true` | Friendbot account funding; automatically unavailable on mainnet |
| `SETTLEMENT_FEE_BPS` | no | `25` | Settlement fee in basis points — disclosed on every instruction before approval; capped on-chain at 1000 bps by the Fee Router contract |
| `PAYSTACK_SECRET_KEY` | no | empty | Paystack secret (`sk_live_…`/`sk_test_…`). Unset = checkout/webhook disabled (503); the 7-day trial gate still applies. Register the webhook in the Paystack dashboard: `https://<APP_URL host>/api/v1/billing/paystack/webhook` |
| `PAYSTACK_CURRENCY` | no | `USD` | Currency for subscription checkout amounts (minor units: cents/kobo). Must be enabled on the Paystack merchant account (this deployment's account supports USD/KES, not NGN) |
| `PAID_API_URL` | no | empty | `apps/paid-api` sidecar base URL (x402/MPP rails) |
| `PAID_API_INTERNAL_SECRET` | no | empty | Shared secret for main-app ↔ sidecar internal calls (≥32 chars when set) |
| `PACTERRA_DOCUMENTS_DIR` | no | `<cwd>/documents` | Local document-store root (evidence/commercial documents) when no S3 bucket is configured |
| `S3_ENDPOINT` | no | `https://s3.<region>.amazonaws.com` | S3-compatible endpoint (AWS S3, MinIO, R2, B2, Spaces) |
| `S3_REGION` | no | `us-east-1` | SigV4 region |
| `S3_BUCKET` | no | empty | Set together with credentials to activate the S3 driver |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | no | empty | Object-store credentials (never logged or sent to clients) |
| `S3_FORCE_PATH_STYLE` | no | `true` | Path-style addressing (needed by MinIO and most non-AWS providers) |
| `REDIS_URL` | no | empty | Enables the Redis rate limiter; failures fail open to the in-memory limiter and reconnect on the next request |
| `NATS_URL` | no | empty | Enables JetStream publishing of domain events; the DB outbox is always the source of truth |
| `LOG_LEVEL` | no | `info` | `debug` \| `info` \| `warn` \| `error` |
| `PRODUCTION_REVIEW_ACK` | no | unset | Mainnet guardrail: must be `true` to acknowledge an independent security review; otherwise a warning is emitted and custody paths stay testnet-shaped |

## Never put in environment files

- User passwords (hashed with bcrypt at rest in the DB)
- Raw secret keys in logs, analytics or ordinary tables (testnet custody keys live encrypted in DevVault with explicit `[TESTNET ONLY]` notes)

## Rotation

- `SESSION_SECRET` rotation invalidates sessions (users sign in again) — safe.
- `DATA_ENCRYPTION_KEY` rotation requires re-encrypting DevVault rows; documented procedure in `docs/THREAT-MODEL.md` (testnet-only data, so rotation is low-risk).
- API credentials are user-rotatable in the Network console; old tokens are revoked by setting `revokedAt`.
