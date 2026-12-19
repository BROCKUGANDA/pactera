# PACTERRA Implementation Ledger

Status: **2026-12-19** (extend-and-harden engagement, milestones M0–M4). This ledger is maintained honestly — nothing below is marked complete unless it demonstrably works in this repository.

---

## Update 2026-12-19 — M0 baseline · M1 testnet acceptance · M2 infra · M3 extensions · M4 verification

### M0 baseline repairs (real regressions found and fixed)
- [x] Local test database schema drift (`plan` column missing on `Organization`) → `prisma db push` against `prisma/db/test.db`; 25 previously failing tests now pass.
- [x] Stale email test after commit 6b5a6c0 (Resend tag values encode `.` as `_`) → assertion corrected to the shipped behaviour.

### M1 testnet E2E acceptance (soroban rail)
- [x] Full journey re-executed on Stellar testnet: RFQ → quotes → award → agreement → dual acceptance → funding tx → evidence → verification → eligibility → release → dispute → independent resolution → second release → specification dispute → authorized refund → reconciliation 4/4 → AgentOS release BLOCKED. Fresh hashes in `docs/DEPLOYMENT-EVIDENCE.md`.
- [x] **Bug found & fixed:** evidence anchoring failed on re-runs (`PacterraError::DuplicateEvidence` = 19) because the Evidence Registry keys anchors by content hash alone and demo content was deterministic. `anchorEvidence` now pre-checks the existing anchor (idempotent, revoked anchors still error) and the demo adds a per-run nonce to evidence content. Zero sync failures on the final run.
- [x] Soroban auth-entry signing hardened: introspection behind `DEBUG_SOROBAN_AUTH`; the SDK's "no unsigned non-invoker entries" case is tolerated (on-chain submission stays authoritative) instead of aborting before submit.

### M2 production infrastructure
- [x] **Bug found & fixed:** the Redis limiter and NATS publisher cached a failed connection forever. Both now drop the cached client on failure/error and reconnect on the next request; Redis client `error` events are handled (no unhandled-event crash).
- [x] Fail-open verified live with unreachable Redis/NATS URLs: pages and APIs returned 200 while logging errors.
- [x] `prisma/schema.postgres.prisma` re-synced from the source schema and validated (`prisma validate`).
- [x] `infra/docker-compose.yml` extended with MinIO (+ one-shot bucket creation) for S3-compatible document storage, and a pre-existing volume-name mismatch fixed (services referenced `pacterra-*` while volumes were declared as `pactera-*`, which would fail `docker compose up`).
- [x] Production deploy stack (`deploy/docker-compose.yml`) now includes MinIO with a persistent volume, a `minio-init` bucket creator, an app `depends_on` health gate, and `/data/documents` for the local fallback; `deploy/.env.example` and `deploy/README.md` document the required credentials.
- Docker is not installed in this environment → Postgres/Redis/NATS/Temporal/MinIO containers were not booted here. Wiring is unchanged, env-gated and fallback-tested; real-service integration remains to be re-run where Docker is available.

### M3 extensions
- [x] **Failure-injection suite** (`tests/failure-modes.test.ts`, 9 tests): insufficient funds pre-flight, executor failure → FAILED (fresh authorization required for recovery), delayed confirmation polled never re-executed, RPC outage keeps SUBMITTED, expired agreement, adapter outage typed error, duplicate webhook scheduling, concurrent worker single dispatch, interrupted-worker reclaim.
- [x] **Expiry enforced at runtime** (was only documented in the state machine): funding refuses expired agreements; release eligibility gains `agreement_not_expired`; refunds stay available as recovery.
- [x] **Webhook hardening:** deliveries are unique per `(endpoint, event)` (replay-safe scheduling), dispatched via an atomic PENDING → SENDING claim (exactly-once under concurrent workers), stale claims reclaimed after 5 minutes.
- [x] **Evidence document storage:** S3-compatible driver (SigV4 via node crypto, no SDK; presigned GET) or local filesystem driver; bytes never in the DB (key + sha256 + mime + size columns); expiring signed download URLs; integrity endpoint re-hashes stored bytes and flags tampering; API upload field + UI attach in the proof-bundle dialog.
- [x] **Negotiation rounds:** alternating structured counteroffers (price/lead/terms/note) between buyer and supplier; tenancy + turn-order enforced; accept rewrites quote figures; thread API + Commerce dialog; every round audited and emitted as a domain event.
- [x] **Smart Account Kit evaluation** documented (`docs/SMART-ACCOUNT-EVALUATION.md`): not adopted pending a public audit; WebAuthn passkeys remain.

### M4 verification (this engagement)
- [x] `npm run typecheck` clean (app, worker, paid-api)
- [x] 86/86 vitest tests (13 files) · 8/8 Playwright E2E (Chromium) · `cargo test` contracts 57/57
- [x] `npm run build` clean · `npm run verify:deployment` ALL CHECKS PASSED (Soroban RPC + Horizon + vault balances)
- [x] Fresh SQLite database bootstraps from the schema (`prisma db push` on an empty file)

### Honestly not covered
- Live S3 bucket/MinIO roundtrip (presign structure is unit-tested; no bucket in this environment).
- "Invalid asset issuer" is not applicable to the current native-XLM rail (no asset registry exists); it maps to future issued-asset support.
- Conflicting attestations are not modelled as a first-class conflict; challenges cover contested evidence.
- Negotiation rounds do not send email notifications yet (audit + domain events only).
- Database-interruption and hard worker-kill chaos are simulated at the claim/outbox level, not via a real kill harness.
- Mainnet remains blocked pending independent contract security review.

---

## ✅ Completed & verified

### Platform foundations
- [x] Next.js 16 + React 19 + TypeScript strict mode; production build passes
- [x] Prisma schema (35+ models) — SQLite dev provider, Postgres-compatible; `db push` verified
- [x] Typed API kernel: auth guard, RBAC permission checks, rate limiting, typed error codes, request ids
- [x] Credential auth: bcrypt hashing, opaque session tokens (hashed at rest), httpOnly cookies, org switching
- [x] RBAC matrix (7 roles × 28 permissions) with adversarial tests
- [x] Hash-chained audit log with tamper detection (verified by test)
- [x] Domain events + transactional outbox + HMAC webhook signing + delivery attempts
- [x] Formal financial state machines (agreement/obligation/payment/dispute) as executable specs
- [x] Money layer: minor-unit digit strings, BigInt arithmetic, strict precision validation (test-verified)

### Stellar integration (LIVE on testnet)
- [x] Account provisioning via friendbot (treasuries, escrow, attestation keys, agent identities)
- [x] Custodial testnet key custody: AES-256-GCM DevVault, in-memory decryption only
- [x] Native escrow rail: real funding / milestone release / refund XLM payments with receipts
- [x] Settlement executor adapter pattern (`native-escrow` | `soroban`) with honest labeling in UI
- [x] Soroban RPC adapter: simulation → assemble → sign → send → poll (activates with deployed contract)
- [x] Horizon indexer: account payment observation → reconciliation entries (MATCHED/UNMATCHED/MISSING)
- [x] Balance pre-flight (insufficient funds → FAILED instruction, recoverable)
- [x] Integration health probes (Horizon, Soroban RPC, Friendbot) with latency + status history
- [x] End-to-end demo journey executed: 1 funding tx, 2 release txs, 1 refund tx, reconciliation 4/4 — `docs/DEPLOYMENT-EVIDENCE.md`

### Product modules
- [x] Command Centre: live system strip, Orbit Engine (R3F, quality tiers + fallbacks), indicators, activity timeline
- [x] Commerce: requests, multi-supplier quotes (revise supported), comparative analysis w/ disclosed methodology, award → PO
- [x] Agreement Studio: header + obligation editor (allocations, dependencies, evidence requirements), graph canvas, templates
- [x] Agreement workspace: lifecycle actions, escrow provisioning, funding, obligation inspector, eligibility scorecard, proof constellation, settlement pulses, transaction inspector, activity
- [x] Proof Network: bundle submission (hash + issuer signature), completeness scoring, buyer/verifier review, rejection, challenges, corrections (supersession), integrity verification endpoint
- [x] Settlement workspace: escrow accounts, instructions with settlement pulses, receipts, reconciliation view
- [x] Disputes: scoped open (single milestone), reviewer assignment (non-disputing org), resolution (RELEASE/REFUND/PARTIAL/WITHDRAWN) with approval routing
- [x] AgentOS: registration (Stellar identity keypair), policy engine (deterministic, order-safe), execution log with decision records, policy simulator, revocation
- [x] Treasury: on-chain vs projection (never conflated), exposure by counterparty, deterministic 30-day forecast + methodology, scheduled payments
- [x] Network console: adapter registry, health monitor, API credentials (shown once, hashed), webhooks (HMAC, test, dispatch tick)
- [x] Intelligence: 6 indicators with source/freshness/methodology disclosure, supplier reliability (platform-data only), deterministic anomaly scan
- [x] Organization: members/invites, approval inbox (pending authorization decisions), audit trail with chain verification
- [x] Public site: landing (7 layers, proof-carrying transaction explainer), pricing (fee disclosure), developers (API surface), live network status

### Orbital Atlas design system
- [x] Full token system (foundation/signature/semantic/elevations), dark theme, focus system
- [x] Space Grotesk / Inter / IBM Plex Mono with tabular numerals
- [x] Original glyph family (38 bespoke icons) + brand marks (SVG favicon, wordmark)
- [x] Signature widgets (11) with real data contracts
- [x] Motion tokens, staggered reveals, settlement flow animation, reduced-motion support
- [x] Opt-in audio feedback + haptics (no autoplay)

### Quality engineering
- [x] 22 vitest tests passing: money precision (incl. over-precision rejection), tenant isolation, agent authority ordering bug (found & fixed by tests), idempotency replay, unauthorized refund, invalid transitions, state machine gates, audit tamper detection, webhook signatures, RBAC matrix
- [x] Production build clean (tsc strict + Next build)
- [x] Preview check: `{"status":"ready"}`

## 🟡 Partially complete

- **Contracts remain unaudited** — compiled and testnet-deployed (see update below); independent security review still required before any mainnet/value use.
- **Native-escrow rail custody** — platform-custodial testnet keys (labeled in-product); the Soroban vault is the production custody path.

## ⛔ Blocked / not started (honest)

- **Mainnet operation** — blocked by design on independent security review.
- **Smart Account Kit passkey accounts** — deferred pending the kits' public audit (WebAuthn passkeys shipped instead; see update).
- **Chaos/failure-injection programme** — partially covered by adversarial + concurrency tests; no dedicated chaos harness yet.

---

## Update 2026-12-16 — audit, polish & harden programme

### Findings fixed (F1–F20)
- [x] Settlement CAS claims (no double-execute under concurrency), tenant-scope closure on create-agreement, segregation of duties on approvals, approval role-satisfaction, single-use approval consumption, audit-chain serialization, webhook secret hashing (disclosed once), SSRF guard on webhook targets, audit export permissions + spreadsheet-formula neutralization, agent daily/monthly budget enforcement, dispute-scoped refund gating, route-level rate limiting, versioned event schemas, redacted public health, deployment verification script.

### Soroban (built, tested, deployed)
- [x] All 6 contracts compile for `wasm32v1-none`; `cargo test` green (incl. money-safety regressions: checked arithmetic, release=reentry-safe checks-effects, fee cap, evidence revocation).
- [x] Deployed to Stellar testnet via Stellar CLI 30 + `scripts/deploy-soroban.mjs`; ids + deploy txs in `docs/DEPLOYMENT-EVIDENCE.md`.
- [x] Server executor speaks the real controller ABI; `npm run demo` with `SETTLEMENT_EXECUTOR=soroban` completed the full journey on-chain (fund, release ×2, authorized refund, reconciliation, agent boundary block).

### x402 / MPP paid rails
- [x] `apps/paid-api`: x402 exact seller with in-process self-facilitation (deterministic; hosted facilitator selectable via `FACILITATOR_URL`), MPP charge mode, internal paid-data route (API-key auth, aggregates only).
- [x] AgentOS `paid_api.purchase` executes policy-gated purchases on both rails (budget/allowlist enforced before any spend; verified settlement txs on testnet).

### Auth & UX
- [x] WebAuthn passkey registration + authentication (password fallback preserved); invite acceptance flow; Freighter connect chip; route guards with `?next=` return; dispute room + templates pages; public pages; admin environment view; reduced-motion + haptics preference; a11y fixes.

### Infrastructure (env-gated, in-process fallbacks)
- [x] `docker-compose.yml` (Postgres :5433, Redis, NATS, Temporal) + generated `prisma/schema.postgres.prisma`.
- [x] Redis-backed rate limiter (`REDIS_URL`), NATS JetStream outbox relay (`NATS_URL`), `apps/worker` Temporal loops (confirmation polling, outbox relay), OpenTelemetry/Sentry instrumentation (`OTEL_*`/`SENTRY_DSN`, optional packages).
- [x] Oracle/ERP/logistics adapters implemented as env-gated REST consumers behind `callAdapter`.

### Commercialization (2026-12-16, later update)
- [x] 7-day free trial per self-serve organization (`trialing` → writes refused with 402 `BILLING_REQUIRED` after expiry; reads + billing stay open). Seeded demo orgs comped (`active`, no period end) so judges never hit the paywall.
- [x] Paystack subscriptions (USD — merchant account supports USD/KES, not NGN): Starter $29/mo · Pro $79/mo (yearly = 10× monthly). Hosted checkout → activation only via server-side verify or HMAC-signed webhook (idempotent by reference, amount cross-checked).
- [x] Refunds: owner/admin-initiated within 14 days via Paystack refund API; org downgrades to `refunded`, everything audited.
- [x] Upgrade banner in app shell (trial ≤3 days / expired / renewing ≤7 days → Billing page). 18 new billing tests (state machine, refund window, webhook HMAC, pricing).

### Verification (this update)
- [x] `tsc --noEmit` clean (app, worker, paid-api); `npm run verify:deployment` passes both executor modes.
- [x] 42/42 vitest tests pass (run sequentially — shared SQLite; parallel heavy suites can time out on slow machines).
- [x] Playwright E2E 8/8 (Chromium): sign-in, wrong-password, route guards, next-param return, agreement/settlement/dispute workspaces.
- [x] Load smoke (`scripts/load-smoke.mjs`): 100 public-endpoint requests.
- [x] Clean-room rehearsal: fresh copy → `npm ci` → env from `.env.example` → `db push` → seed → production build → demo (see `docs/DEPLOYMENT-EVIDENCE.md` clean-room run).


---

## Update 2026-12-15 — TERRA FLUX retheme + feature expansion (session 2)

### Preview incident (fixed)
- [x] Root cause of HTTP 500 on `/`: `SESSION_SECRET` / `DATA_ENCRYPTION_KEY` missing from runtime env (env file did not survive sandbox recycle). Fresh dev-only secrets generated; `preview-check` now reports `{"status":"ready"}`.
- [x] `DATABASE_URL` repointed to the seeded demo database and re-seeded cleanly (`npm run db:seed`).
- [x] **Missing `(app)/layout.tsx` discovered and fixed** — authenticated pages were rendering without the application shell (no nav rail, palette, bell, or toast host). Shell now wraps every module page.

### Theme: Orbital Atlas → TERRA FLUX (unique identity)
- [x] Full palette transplant across 23 files via deterministic script (`scripts/retheme.py` + `scripts/fix_hex.py`): deep loam/botanical darks, warm parchment ink, lumen clay `#E88A5C`, moss jade `#58D9A0`, lichen gold `#DCB264`, iris `#B49BD9`.
- [x] Signature surfaces: `terra-survey` grid + `terra-ridge` contour textures; clay→gold primary gradient; updated favicon `mark.svg`.
- [x] Verified visually (landing, Command Centre, Agreements, Treasury) via browser screenshots.

### New server capabilities (all real, tenant-scoped, audited)
- [x] `GET /api/v1/search` — global workspace search (agreements, RFQs, suppliers, agents, evidence, tx hashes)
- [x] `GET|POST /api/v1/notifications` — derived notification centre (approvals, reviews, disputes, expiries, failing webhooks, agent blocks) with persisted read-state (new `NotificationState` model)
- [x] `GET /api/v1/export/{agreements|obligations|ledger|receipts|audit|agents|quotes|scheduled}` — CSV exports in minor units
- [x] `GET /api/v1/events/stream` — SSE live domain-event ticker (heartbeat every 15s, cursor-based)
- [x] `GET|POST|PATCH /api/v1/catalog` — supplier catalog CRUD + verified-supplier marketplace scope
- [x] Procurement: `decide_quote` (shortlist/reject), `clone_request`, `cancel_request`, `?view=stats`
- [x] Treasury: `schedule_payment`, scheduled-payment cancellation, `?view=accounts`; agents: suspend/resume (`PUT`)
- [x] Organization: `update_org` (audited before/after), `revoke_sessions`, `verify_audit_chain`, filtered audit view, sessions view

### New product features (client)
- [x] Shell v2: notification bell + centre (unread badge, mark-all-read), ⌘K palette v2 (debounced server search, keyboard navigation, quick actions, recent items), keyboard shortcut overlay (`?`), G-then-key navigation, tones toggle
- [x] Command Centre: live SSE activity ticker, quick-action row, activation-path checklist (derived from real state), anomaly scan panel, commerce pipeline stats, exports
- [x] Commerce: pipeline stats strip, deadline countdowns, quote shortlist/reject with best-quote recommendation, RFQ clone/cancel, catalog marketplace + supplier item creation
- [x] Agreements: status filter chips with counts, expiring-soon radar (14d), template library dialog (`?template=` deep-link into Studio), CSV export
- [x] Agreement detail: agreement health score (weighted obligation progress), revision history viewer, settlement fee disclosure (fee + net per release instruction), expiry countdown
- [x] Proof Network: stats strip, status/kind filters, hash copy buttons
- [x] Settlement: settled-volume/confirmed/in-flight/failed KPIs, direction+status filters, ledger export
- [x] AgentOS: approval inbox (approve/reject from list page), daily budget utilisation meters, suspend/resume, policy simulator retained, export
- [x] Treasury: scheduled payments panel with cancellation + countdowns, reconciliation status panel, ledger export
- [x] Intelligence: settlement-volume-by-month bar chart (real confirmed flow), supplier concentration donut
- [x] Network: credential revocation, webhook test-fire, secret copy-once display
- [x] Organization: audited org settings editor, active sessions panel + sign-out-other-devices, audit chain verify button, audit filter, audit export
- [x] New primitives: `bits.tsx` (Countdown, CopyButton, ScoreRing, MeterBar, LiveDot, Kbd, timeAgo), `charts.tsx` (Sparkline, BarSeries, Donut, ForecastStrip) — dependency-free SVG

### Verification (this update)
- [x] `tsc --noEmit` clean; 22/22 vitest tests pass; `preview-check` = ready
- [x] Endpoint smoke tests with an authenticated session: search (6ms), notifications, proc stats, catalog market, CSV export (real headers), SSE stream (open + activity events)
- [x] Browser-verified: sign-in → Command Centre (live ticker streaming real events), palette server search (found seeded agent), Agreements, Treasury (10,000 XLM on-chain observed)

## Verification commands

```bash
npm run build          # production build
npm test               # 42 adversarial/domain tests (run sequentially)
npx playwright test    # 8 E2E smoke tests (seeded DB, :3100)
npm run db:seed        # demo ecosystem (friendbot-funded testnet accounts)
npm run demo           # full journey with real txs → docs/DEPLOYMENT-EVIDENCE.md
npm run verify:deployment
curl localhost:3000/api/v1/public/health | jq .data.status   # "operational"
```
