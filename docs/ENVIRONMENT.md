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
| `LOG_LEVEL` | no | `info` | `debug` \| `info` \| `warn` \| `error` |
| `PRODUCTION_REVIEW_ACK` | no | unset | Mainnet guardrail: must be `true` to acknowledge an independent security review; otherwise a warning is emitted and custody paths stay testnet-shaped |

## Never put in environment files

- User passwords (hashed with bcrypt at rest in the DB)
- Raw secret keys in logs, analytics or ordinary tables (testnet custody keys live encrypted in DevVault with explicit `[TESTNET ONLY]` notes)

## Rotation

- `SESSION_SECRET` rotation invalidates sessions (users sign in again) — safe.
- `DATA_ENCRYPTION_KEY` rotation requires re-encrypting DevVault rows; documented procedure in `docs/THREAT-MODEL.md` (testnet-only data, so rotation is low-risk).
- API credentials are user-rotatable in the Network console; old tokens are revoked by setting `revokedAt`.
