# PACTERRA Demonstration Script

Repeatable by a judge without access to any developer environment. Two paths: **scripted** (2 minutes, real transactions) and **interactive** (click-through).

## Path A — Scripted journey (recommended first)

```bash
git clone <repo> && cd pacterra
npm install
npx prisma db push
cp .env.example .env
npm run db:seed        # provisions orgs + friendbot-funded testnet accounts (~30s)
npm run demo           # runs the full journey with REAL Stellar testnet transactions (~2min)
```

What the script does (all verified, hashes land in `docs/DEPLOYMENT-EVIDENCE.md`):

1. **Procurement** — buyer Helios Grid opens an RFQ for 40 solar inverters (2200 XLM budget); AfriSolar and Savanna Power quote; comparative analysis with disclosed methodology; buyer awards (scores are advisory).
2. **Agreement** — PT reference created: 1990 XLM across 3 milestones (dispatch 30% / delivery 50% / installation 20%), dependency chain M1→M2→M3, verifier org recorded. Both parties accept → ACTIVE.
3. **Funding** — escrow account provisioned; FUNDING approval in buyer inbox approved; **REAL testnet payment** buyer → escrow. Hash printed + explorer link.
4. **M1** — supplier submits a proof bundle (attestation + serials) hashed SHA-256 and signed with the issuer's ed25519 attestation key; buyer verifies; integrity check VALID; eligibility 6/6 checks; RELEASE approval approved; **REAL payment** escrow → supplier.
5. **M2** — evidence submitted; buyer opens a **dispute** (quality discrepancy) — only this milestone holds; Meridian assigned as independent reviewer; resolves RELEASE (remedy agreed); approval lands in buyer's inbox; verification; **REAL payment**.
6. **M3** — verifier submits inspection finding a specification mismatch; dispute resolved **REFUND**; **REAL payment** escrow → buyer under the REFUND authorization.
7. **Reconciliation** — Horizon observations matched 4/4 to internal instructions; escrow fully accounted (released + refunded = funded).
8. **AgentOS** — agent attempts `settlement.release` for 995 XLM → **BLOCKED BY POLICY** (operation not permitted + over limit); a permitted op above threshold correctly escalates to human approval.

**Verify independently:** paste any transaction hash at `https://stellar.expert/explorer/testnet/tx/<hash>` — real network transactions between the printed accounts.

## Path B — Interactive walkthrough

1. `npm run db:seed && npm run dev` → open the app.
2. **Sign in** as `amina@heliosgrid.demo` / `pacterra-demo-2026` → Command Centre: system strip (ledger #, executor rail, fee), Orbit Engine with live state, indicators with methodology.
3. **Agreements** → open the demo agreement `PT-…` → Obligation Graph; click M1 → eligibility scorecard, proof constellation, transaction inspector with explorer links.
4. **Settlement** → instructions with settlement pulses; receipts; reconciliation panel.
5. **Proof Network** → bundles; click evidence → hash + signature status; challenge flow available.
6. **AgentOS** → policy simulator: pick the agent, attempt `settlement.release` → BLOCKED with recorded reasons; attempt `rfq.create` at 300 XLM → allowed + human-approval escalation.
7. **Treasury** → on-chain balance vs projection; exposure; 30-day forecast.
8. **Organization** → approval inbox; audit trail (chain verified intact).
9. Create a **new agreement** end-to-end: Agreement Studio → build graph → create → submit → switch to supplier tab (`kofi@afrisolar.demo`) → accept → fund → evidence → verify → release. Every step writes to the audit chain.

## Path C — Soroban contract verification (optional, requires Rust)

See `contracts/README.md`: `cargo test` runs the adversarial authorization suites; the deployment script wires the vault to the app by setting `SETTLEMENT_EXECUTOR=soroban` + contract id.

## Demo accounts

| Role | Email | Password | Org |
| --- | --- | --- | --- |
| Buyer | amina@heliosgrid.demo | pacterra-demo-2026 | Helios Grid Ltd |
| Supplier | kofi@afrisolar.demo | pacterra-demo-2026 | AfriSolar Manufacturing |
| Verifier | nadia@meridianinspect.demo | pacterra-demo-2026 | Meridian Inspection Group |
| Supplier 2 | joseph@savannapower.demo | pacterra-demo-2026 | Savanna Power Systems |
