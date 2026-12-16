# PACTERRA Paid API (x402 + MPP sidecar)

Standalone Express 5 service selling two data products for USDC on Stellar
testnet, and buying them back as an agent would. It never touches the main
app database: data comes from `POST /api/v1/internal/paid-data` on the main
API, authenticated with a scoped API key (`intelligence.read`).

| Route | Rail | Price | Notes |
|---|---|---|---|
| `GET /paid/supplier-reliability` | x402 `exact` via facilitator | $0.05 USDC | `payTo` = `STELLAR_RECIPIENT` (G… with USDC trustline). Default facilitator `https://x402.org/facilitator` (testnet, no key); set `FACILITATOR_URL` + `OZ_API_KEY` for OZ Channels. |
| `GET /metered/usage-history` | MPP Charge (direct SAC) | 0.001 USDC | `mppx@0.6.31` + `@stellar/mpp@0.7.x` (pins `@stellar/stellar-sdk@^15` in this sidecar only). In-memory store in dev. |
| `POST /internal/purchase` | shared-secret guarded | — | Executed by main-app AgentOS after the deterministic policy gate. Body `{kind: "x402" \| "mpp-charge"}` → `{txHash}`. |
| `GET /.well-known/mpp` | discovery | — | Agent-discoverable payment methods. |

## Setup

```bash
npm install            # in apps/paid-api (own lockfile; SDK 15 pinned for MPP)
npm run setup          # generates keys, friendbot XLM, USDC trustlines, writes .env
# LAST MANUAL STEP: fund payer with testnet USDC at https://faucet.circle.com
npm run dev            # :4310
npm run client         # buys both products end-to-end, prints settlement hashes
```

Main-app env once running:

```
PAID_API_URL=http://127.0.0.1:4310
PAID_API_INTERNAL_SECRET=<same secret as sidecar .env>
```

Sidecar `.env` (see `.env.example`): `STELLAR_RECIPIENT`, `PAYER_SECRET`,
`MPP_SECRET_KEY` (≥32 bytes), `MAIN_API_KEY` (a `pt_…` credential scoped
`intelligence.read` for the buyer org), `PAID_API_INTERNAL_SECRET`.

## Version pinning notes (verified at install time)

The installed set is recorded in `package-lock.json`. MPP's peer ranges
(`@stellar/mpp@0.7.x` → `mppx ^0.6.31`, `@stellar/stellar-sdk ^15`) conflict
with the main app's SDK 17.4.0, which is exactly why this sidecar exists as a
separate package. x402 packages are all v2 (same major) per the Stellar
agentic-payments guide. If a future install re-resolves differently, pin to
the guide's set and record the error here — do not force legacy peer deps
into either app.

## Explicitly not built

- MPP Session mode (channel contract) — Charge covers metered per-request
  payments; session deployment is deferred, not simulated.
- Browser-side x402 signing — clients run server-side by design.

An HTTP payment receipt proves payment, never physical-world fulfilment:
evidence verification remains the Proof Network's job.
