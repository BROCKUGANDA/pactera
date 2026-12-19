<div align="center">

# PACTERRA

**Commerce, proved. Payments, programmed.**

Programmable commerce, verifiable settlement and autonomous financial infrastructure on **Stellar / Soroban**.

</div>

---

PACTERRA connects procurement, commercial agreements, verifiable evidence, programmable settlement and policy-bound autonomous agents into one operating system. Money moves when the agreed work is **verifiably** complete — and every financial action is authorized, auditable and reconciled against the chain.

The core concept is the **Proof-Carrying Transaction**: every settlement is connected to the agreement that created it, the obligations it depends on, the evidence that verified them, the human authorization that approved it, and the on-chain receipt that moved the money.

## What is actually implemented (honest ledger)

| Capability | Status | Notes |
| --- | --- | --- |
| Organizations, members, RBAC, sessions | ✅ Working | httpOnly cookie sessions, hashed passwords, permission matrix, tenant isolation on every query |
| Procurement → quotes → comparison → award | ✅ Working | Disclosed scoring methodology; buyers decide |
| Structured negotiation rounds | ✅ Working | Alternating counteroffers (price/lead/terms/note) between both parties; turn order + tenancy enforced; accept rewrites the quote; every round audited |
| Agreement Studio + Obligation Graph editor | ✅ Working | Dependency DAG with cycle rejection, allocations must sum to total, evidence requirements per milestone |
| Proof Network (bundles, hashes, signatures, review, challenges) | ✅ Working | SHA-256 content hashes, ed25519 signatures by issuer attestation keys, buyer/verifier review, challenge workflow |
| Evidence document storage | ✅ Working | S3-compatible driver (SigV4, no SDK) or local filesystem; bytes never in the DB (key + sha256 only); expiring signed downloads; integrity endpoint re-hashes stored bytes |
| Settlement Engine (escrow, funding, milestone release, refunds) | ✅ Working | Deterministic eligibility (6 checks), approval gates, idempotency keys, receipt per transaction |
| **Real Stellar testnet settlement** | ✅ Working | Native escrow rail: funding, releases and refunds are REAL XLM payments between provisioned accounts — hashes in `docs/DEPLOYMENT-EVIDENCE.md` |
| Soroban contract suite | ✅ Working (testnet) | 6 contracts built (`wasm32v1-none`), deployed to Stellar testnet, and exercised end-to-end via `SETTLEMENT_EXECUTOR=soroban` (fund → evidence → verify → release → dispute → refund). Contract ids + tx hashes in `docs/DEPLOYMENT-EVIDENCE.md`; rebuild/redeploy via `contracts/build.ps1|sh` + `scripts/deploy-soroban.mjs` |
| Reconciliation (internal ledger ↔ Horizon) | ✅ Working | Horizon-observed payments matched to instructions; unmatched/missing surfaced |
| Dispute workflow (scoped hold, review, resolution) | ✅ Working | Only the disputed milestone holds; resolution routes approvals to the paying org |
| AgentOS (registration, policy engine, execution log, simulator) | ✅ Working | Deterministic policy evaluation; agents cannot move money (settlement routes require human approval records) |
| Treasury (on-chain vs projection, exposure, forecast) | ✅ Working | On-chain balances observed live from Horizon; internal projections labeled as such |
| Intelligence (indicators with source/freshness/methodology) | ✅ Working | No invented credit scores; anomaly scan is deterministic rules |
| Network (adapter registry, health probes, API keys, signed webhooks) | ✅ Working | Oracle/ERP/logistics adapters are real env-gated REST consumers (`callAdapter`); x402 + MPP payment rails are live in `apps/paid-api` (below) |
| Paid-API rails (x402 exact + MPP charge) | ✅ Working (testnet) | `apps/paid-api` sells premium data over Stellar testnet USDC: x402 with in-process self-facilitation (no hosted dependency) and MPP charge mode. AgentOS `paid_api.purchase` executes policy-gated purchases against it; internal aggregates are served only with a hashed API key |
| Commercialization (7-day trial, Paystack billing, refunds) | ✅ Working | New orgs get a 7-day full-access trial; writes return 402 `BILLING_REQUIRED` after expiry (reads/billing stay open). Plans via Paystack hosted checkout, activation on server-side verify or signed webhook, 14-day admin refunds. Seeded demo orgs are comped so judges never hit the paywall |
| Branded transactional email (Resend) | ✅ Working | Orbital-Atlas branded emails for every flow — welcome/trial, invites, passkeys, billing lifecycle, agreement lifecycle, evidence, settlement releases/refunds, disputes, procurement awards, AgentOS purchases/policy denials — sent to the acting user and organization owners/admins, logged in `EmailLog`; unset key = safe no-op |
| Audit trail (hash-chained, tamper-evident) | ✅ Working | Chain verification walks every entry; breakage is detected |
| 3D Orbit Engine | ✅ Working | R3F scene driven by live agreement state; quality tiers + static fallback |
| Tests | ✅ 86 unit/domain + 8 E2E passing | Money precision, security/adversarial, state machines, audit chain, RBAC, CAS concurrency, SoD, agent budgets, export/webhook hardening, failure injection (insufficient funds, expired agreement, RPC outage, delayed confirmation, duplicate webhook, worker crash reclaim), negotiation rounds, document storage; Playwright sign-in/unauthorized/journey smoke |

**Intentionally deferred:** Smart Account Kit passkey accounts (client kits have not completed a public audit — WebAuthn passkeys over the existing session model are shipped instead, with password fallback; see `docs/SMART-ACCOUNT-EVALUATION.md`), mainnet operation (testnet only; production requires an independent security review). PostgreSQL/Redis/NATS/Temporal are production wirings with in-process fallbacks (see `docs/ENVIRONMENT.md`); the demo path needs none of them.

## Quick start (judge path)

```bash
# 1. Install + database (SQLite for development; Postgres-ready schema)
npm install
npx prisma db push

# 2. Configure (replace the two dev secrets before any non-local use)
cp .env.example .env     # defaults target Stellar TESTNET

# 2b. (Optional) Soroban rail: reuse the deployed testnet contracts recorded in
#     docs/DEPLOYMENT-EVIDENCE.md, or redeploy your own (contracts/README.md):
#     SETTLEMENT_EXECUTOR=soroban + SOROBAN_*_ID values in .env, then:
npm run verify:deployment

# 3. Seed the demonstration ecosystem (real friendbot-funded testnet accounts)
npm run db:seed

# 4. Run
npm run dev              # http://localhost:3000
```

**Demo credentials** (password `pacterra-demo-2026` for all):
- Buyer: `amina@heliosgrid.demo` (Helios Grid Ltd)
- Supplier: `kofi@afrisolar.demo` (AfriSolar Manufacturing)
- Verifier: `nadia@meridianinspect.demo` (Meridian Inspection Group)

**Run the end-to-end journey** (creates REAL Stellar testnet transactions):
```bash
npm run demo        # ~2 minutes; writes docs/DEPLOYMENT-EVIDENCE.md with tx hashes
```

The journey executes the full acceptance path: RFQ → quotes → award → agreement → dual acceptance → escrow → funding tx → evidence → verification → eligibility (6/6) → **release tx** → dispute → independent resolution → **second release tx** → specification dispute → **authorized refund tx** → reconciliation (4/4 matched) → AgentOS boundary demonstration (release attempt BLOCKED).

Every transaction hash links to the Stellar testnet explorer and can be verified independently.

## Architecture

```
src/
  app/                    Next.js 16 (App Router) — public SSR + authenticated workspaces + REST API v1
  server/
    domains/              Modular business domains (procurement, agreements, evidence,
                          settlement, agents, treasury, network, intelligence, organization)
    stellar/              Typed client, account provisioning, settlement executor adapter,
                          indexer/reconciliation
    state-machines.ts     Formal financial state machines (agreement/obligation/payment/dispute)
    audit.ts              Hash-chained, tamper-evident audit trail
    events.ts             Domain events + transactional outbox + HMAC webhook signing
    rbac.ts               Role → permission matrix
  components/             Orbital Atlas design system, signature widgets, Orbit Engine
contracts/                Soroban suite (Rust) — 6 contracts + tests + deployment guide
docs/                     Deployment evidence, threat model, environment, demo script
```

**Backend shape:** a modular monolith inside Next.js route handlers with NestJS-style domain boundaries (validation → RBAC → domain service → audit → events). Domains are independently extractable services; the data contract (typed domain events) is the extraction seam. PostgreSQL is the production target (`prisma/schema.postgres.prisma`, generated by `scripts/sync-postgres-schema.mjs`; `docker compose up -d postgres` for local infra). Redis rate limiting, the NATS outbox relay and `apps/worker` Temporal loops activate from env vars and fall back to in-process equivalents — the demo path needs none of them. `apps/paid-api` is the standalone x402/MPP seller the AgentOS runtime purchases from.

**The rule that shapes everything:** the server is the single source of financial truth. The frontend renders and submits; it never decides state. A payment is CONFIRMED only when Horizon observes the transaction succeed — submission never marks money as moved.

## Design system: The Orbital Atlas

A visual language inspired by orbital mechanics, precision instruments and deep-space navigation — not a fintech template.

- **Tokens**: Void/Obsidian/Deep-Orbit/Graphite foundation; Ion Cyan, Plasma Teal, Solar Gold, Nebula Violet signatures; semantic success/warning/danger/info; full dark theme with surface elevations.
- **Typography**: Space Grotesk (display), Inter (operational), IBM Plex Mono (addresses/hashes/amounts, tabular numerals).
- **Original glyphs**: bespoke stroke-based icon family for every domain concept (`src/components/glyphs.tsx`) — no generic icon library as identity.
- **Signature widgets**: Orbital Agreement Card, Obligation Graph, Proof Constellation, Settlement Pulse, Verification Scorecard, Agent Permission Matrix, Treasury Exposure Map, Financial Activity Timeline, Transaction Inspector, Cross-Org Activity Graph, Integration Health Monitor.
- **Orbit Engine**: React Three Fiber scene connected to live application state (funded agreements illuminate orbits, released settlements emit travelling light), with mobile/reduced-motion/WebGL-failure fallbacks.
- **Motion**: token-based durations, `prefers-reduced-motion` honored.
- **Audio/haptics**: opt-in feedback tones and device haptics; never autoplay.

## Security posture (summary — full model in `docs/THREAT-MODEL.md`)

- Tenant isolation enforced at the data layer on every query (`authorizeForOrg` gate).
- Financial authority separated from agent intelligence: agents can never hold release/refund/funding authority; the settlement domain requires approval records decided by human roles.
- Deterministic eligibility evaluation shared by UI, API and tests.
- Idempotency keys on every financial instruction (`fund_<agreement>`, `release_<obligation>`, `refund_<scope>`) — duplicate submission cannot double-spend.
- Amounts as minor-unit digit strings, BigInt arithmetic, precision validated (over-precision rejected, not truncated).
- Passwords bcrypt-hashed; sessions are hashed opaque tokens in httpOnly cookies; secrets encrypted at rest (AES-256-GCM) for testnet custody only.
- Webhooks HMAC-signed (`X-PACTERRA-Signature: t=<ts>,v1=<mac>`); API credentials hashed at rest.
- Hash-chained audit log with tamper detection exposed in the product.
- Security headers (nosniff, DENY framing, referrer policy) at the edge.

## Testing

```bash
npm test                  # 42 tests: money precision, adversarial authorization, tenant isolation,
                          # idempotency, CAS concurrency, SoD, agent budgets, audit tamper detection,
                          # RBAC, webhook/export hardening, dispute-refund gate, state machines
npx playwright test       # 8 E2E smoke tests (Chromium): sign-in, route guards, workspace journeys
                          # (requires seeded DB; reuses a running dev server on :3100)
node scripts/load-smoke.mjs http://localhost:3100   # 100-request public-endpoint load smoke
cargo test --manifest-path contracts/Cargo.toml     # Soroban contract tests (build wasms first)
```

Run tests sequentially on slow machines — the domain suite shares one SQLite file and
parallel heavy suites can time out spuriously.

## Environment

See `.env.example` and `docs/ENVIRONMENT.md`. Everything targets **Stellar testnet** by default. Moving to mainnet requires `PRODUCTION_REVIEW_ACK=true` and an independent security review — the platform refuses to pretend otherwise.

## Repository map

- `docs/DEPLOYMENT-EVIDENCE.md` — transaction hashes from the scripted journey
- `docs/DEMO.md` — click-through demo script (repeatable by a judge)
- `docs/THREAT-MODEL.md` — assets, threats, controls, residual risks
- `docs/ENVIRONMENT.md` — every environment variable
- `docs/IMPLEMENTATION-LEDGER.md` — complete done/partial/blocked status
- `docs/API.md` — REST surface
- `contracts/README.md` — Soroban build/test/deploy + judge verification checklist
