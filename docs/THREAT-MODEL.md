# PACTERRA Threat Model

Scope: the shipped system (Next.js application + API + SQLite/Postgres + Stellar testnet integration + Soroban contract sources). The model follows STRIDE-style categorization with explicit residual risks. This is a living document, not a compliance artifact.

## 1. Assets

| Asset | Where | Sensitivity |
| --- | --- | --- |
| Escrow funds | Stellar testnet accounts (custodial keys, DevVault-encrypted) | HIGH on mainnet; testnet-value today |
| Private keys (treasury, escrow, attestation, agent identity) | DevVault rows, AES-256-GCM with `DATA_ENCRYPTION_KEY` | CRITICAL — never logs, never plaintext at rest |
| User credentials | bcrypt-hashed in DB | HIGH |
| Sessions | opaque random tokens; only sha256 hashes stored | HIGH |
| Audit chain | append-only hash-chained rows | HIGH (integrity) |
| Evidence content hashes + signatures | DB + registry contract | MEDIUM (integrity + provenance) |
| API credentials / webhook secrets | hashed at rest (webhook signing secrets disclosed once at creation) | HIGH |
| Commercial data (agreements, quotes) | DB, tenant-scoped | MEDIUM-HIGH |

## 2. Trust boundaries

1. Browser ⇄ Next.js server (cookie session; all authorization server-side)
2. Server ⇄ Stellar Horizon / Soroban RPC (untrusted responses; validated + status-checked)
3. Platform ⇄ webhooks receivers (HMAC-signed, receiver must verify)
4. Agents ⇄ domain services (policy engine gate; agents have no direct DB/financial authority)
5. Off-chain ⇄ contracts (cross-contract reads; admin-gated mutations)

## 3. Threats and controls

### Authentication & sessions
- **Credential stuffing / brute force** — bcrypt cost 12; sign-in rate limited (20/min/IP); opaque session tokens (32 bytes base64url), stored hashed, 14-day expiry.
- **Session theft** — httpOnly, SameSite=Lax cookies; `secure` in HTTPS deployments; no token in localStorage.
- **Residual:** WebAuthn passkeys shipped (registration + authentication, password fallback); Smart Account Kit deferred pending its public audit. No 2FA beyond passkeys yet.

### Authorization & tenant isolation
- **Cross-tenant read/write** — every authenticated request passes `authorizeForOrg`; every domain query is org-scoped; agreement access checks buyer/supplier/verifier/admin membership. Tested adversarially (`tests/security.test.ts`).
- **Privilege escalation via RBAC** — permissions come from the server-side matrix; the client role chip is cosmetic. `agent.admin` is unreachable for AGENT/DEVELOPER roles.
- **Residual:** no per-row encryption; org membership changes are audited but not re-verified retroactively.

### Financial correctness
- **Double settlement** — idempotency keys unique per instruction scope (`release_<obligation>`); instruction state machine refuses re-execution after CONFIRMED; on-chain the state gate requires exactly `Authorized`.
- **Submission ≠ settlement** — CONFIRMED requires the funding/payment to be observed (escrow balance / Horizon fetch); FAILED instructions preserve state for recovery; reconciliation matches internal ledger to Horizon and surfaces mismatches.
- **Precision loss** — amounts are digit-string minor units; BigInt arithmetic; `toMinor` rejects over-precision input rather than truncating (tested).
- **Insufficient funds** — pre-flight balance check before submission; failure recorded as FAILED with reason, recoverable.
- **Unauthorized refund/release** — approval records required, decided by human roles (OWNER/ADMIN/BUYER); dispute resolutions route approvals to the paying org. Tested.
- **Residual:** both rails are testnet-only. The native rail uses platform-held testnet keys (labeled in-product). The Soroban vault (deployed on testnet, unaudited) moves custody on-chain, but release/refund calls are still operator-signed by the contract admin key — production custody (delegated smart-account signing / external custody) remains future work.

### Agents (AgentOS)
- **Prompt injection / tool escalation** — agents hold no API authority: agent policy evaluation is deterministic server code, not LLM behavior. Out-of-policy operations are blocked even when amounts would trigger human-approval escalation (order matters, tested). Agents cannot call approval decisions (RBAC requires USER role context).
- **Self-modification** — policy updates are RBAC-guarded to human roles; the API rejects agent-context mutations with `POLICY_DENIED`.
- **Residual:** agents execute real policy-gated purchases (`paid_api.purchase` settles on testnet) but there is no LLM runtime in this build — triggers are API/human-initiated; any future LLM sits strictly behind this same deterministic gate.

### Webhooks & integrations
- **Replay/forgery** — `X-PACTERRA-Signature: t=<ts>,v1=HMAC(secret, ts.body)`; HTTPS-only endpoints; bounded attempts (≤5) then dead-letter.
- **External outage** — adapter health probes with timeouts; integration statuses surface DEGRADED/DOWN; settlement executor throws typed `INTEGRATION_UNAVAILABLE` instead of guessing.
- **Residual:** no webhook timestamp-freshness enforcement on the receiver side is our responsibility to document — receivers must check `t` (documented in Developers page).

### Smart contracts
- **Unauthorized release** — caller must be admin; obligation must be Authorized; no dispute hold; single-use authorization bound to (agreement, obligation, amount); tested adversarially in `contracts/*/src/test.rs`.
- **Overflow** — checked arithmetic helpers in `common`; no unchecked adds on balances.
- **Fee abuse** — FeeRouter hard-caps fees at 1000 bps; `set_fee_bps` refuses higher values.
- **Residual:** contracts are compiled, `cargo test`-green and deployed on Stellar testnet, but UNAUDITED; testnet-only until independent review. The ops signer key is the residual trust root.

### Infrastructure
- **SQL injection** — Prisma parameterized queries exclusively; no raw string SQL (`$executeRawUnsafe` used only with constant strings in tests).
- **XSS** — React escaping everywhere; no `dangerouslySetInnerHTML` in the codebase.
- **CSRF** — SameSite=Lax cookies + JSON-only POST bodies with `Content-Type: application/json` (cross-origin form posts cannot set this header); state-changing routes require the session cookie.
- **Rate abuse** — sliding-window limiter per IP+route (global 900/min, auth 20/min, settlement 30/min). A Redis-backed limiter implements the same interface and activates via `REDIS_URL`; the in-process limiter remains the default.
- **Key compromise** — keys encrypted at rest; decryption only in-memory per process; DevVault rows carry `[TESTNET ONLY]` markers; production must move to delegated smart-account signing or external custody.

## 4. Data protection
- Secrets never logged: audit `before/after` payloads are domain facts (amounts, hashes, refs), never credentials.
- Evidence content is stored plaintext in DB (documents-as-text) — acceptable for demo; production adds S3-compatible storage + signed URLs (adapter registered).

## 5. Incident response hooks
- `Integration` health rows + `ReconciliationEntry` mismatches are the financial-integrity alarm surface.
- `verifyAuditChain()` detects audit tampering; exposed in Organization → Audit.
- Settlement failures emit `settlement.failed` events with reasons; instructions retain state for manual recovery.

## 6. Known limitations (stated plainly)
1. Custodial testnet escrow is NOT a production custody design.
2. Smart contracts unaudited.
3. Rate limiting is in-process (single-node).
4. Sessions are not bound to device fingerprints.
5. No formal verification of contracts (checked arithmetic + tests only).
