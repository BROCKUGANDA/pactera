# PACTERRA — Stellar Testnet Deployment Evidence

Generated: 2026-12-15T12:58:00.189Z
Network: Stellar TESTNET (passphrase `Test SDF Network ; September 2015`, Protocol 30)
Executor: native-escrow rail — every settlement instruction below is a REAL Stellar testnet payment between provisioned accounts. The Soroban Escrow Vault contract ships in /contracts and activates via SETTLEMENT_EXECUTOR=soroban once deployed.

## 1. Procurement
- Request RFQ-3RBS-0190 opened by Helios Grid Ltd (budget 2200 XLM)
- Quote from AfriSolar Manufacturing: 1990 XLM / 24d
- Quote from Savanna Power Systems: 2075 XLM / 16d
- Comparative analysis (advisory): Savanna Power Systems 98, AfriSolar Manufacturing 87 — methodology disclosed in-product
- Buyer awards AfriSolar Manufacturing (manufacturing capability outweighs the 16-day lead advantage; scores are advisory only)
- Purchase order PO-OCFF-0203 issued to AfriSolar Manufacturing

## 2. Agreement
- PT-2026-FYDX created: 1990 XLM across 3 milestones (30/50/20), verifier Meridian Inspection Group
- Submitted for acceptance; buyer and supplier accepted → ACTIVE

## 3. Funding (Stellar testnet transactions)
- Liquidity top-up: 3000 XLM from platform testnet reserve → buyer treasury (demo accounts are friendbot-funded)
- Escrow account provisioned: GCXOGV5CEL5QYVGQVNO62NMKSP3ILUN3UEI7BOVEGFL4UKLCBNGARDN7 (Native escrow rail (real Stellar testnet XLM, pre-contract settlement executor))
- FUNDING tx: 6aa76b47fff1c32f9221fc8efa11f53e40e12517d447b4502bd8210b73cbfa7d — 1990 XLM buyer → escrow
  Explorer: https://stellar.expert/explorer/testnet/tx/6aa76b47fff1c32f9221fc8efa11f53e40e12517d447b4502bd8210b73cbfa7d

## 4. Milestone M1 — dispatch (evidence → verification → release)
- Supplier submitted proof bundle (completeness 100%)
- Buyer verified the bundle → obligation VERIFIED
- Integrity check: hash VALID, signature VALID (ed25519, issuer attestation key)
- Release eligibility: ELIGIBLE (6/6 checks pass)
- RELEASE tx: 022750a6fe8a1a344d572b5966dc7b9577762d86d6920a58e7adfb42ec1b8d34 — 597 XLM escrow → AfriSolar Manufacturing
  Explorer: https://stellar.expert/explorer/testnet/tx/022750a6fe8a1a344d572b5966dc7b9577762d86d6920a58e7adfb42ec1b8d34

## 5. Milestone M2 — delivery with dispute and recovery
- Buyer opened dispute cmxopj96… on M2 only — M3 and other agreements unaffected (scoped hold)
- Independent reviewer assigned: Meridian Inspection Group → UNDER_REVIEW (milestone ON_HOLD)
- Verifier resolved: RELEASE (remedy agreed) → creates RELEASE approval for buyer
- M2 eligibility after resolution: ELIGIBLE — RELEASE tx: d40ceb0337a1dcaaa94b3c1d85ee1914fff6fd22897dde83d63449f7e2c3db5f — 995 XLM
  Explorer: https://stellar.expert/explorer/testnet/tx/d40ceb0337a1dcaaa94b3c1d85ee1914fff6fd22897dde83d63449f7e2c3db5f

## 6. Milestone M3 — specification dispute resolved by authorized refund
- Verifier resolved: REFUND → REFUND approval lands in the buyer's inbox
- REFUND tx: 9aebb47ebc08aa13010e424ae6ac2d6406f14cdac910aa883a60b81ed4cb6131 — 398 XLM escrow → buyer treasury (authorized via dispute resolution + REFUND approval)
  Explorer: https://stellar.expert/explorer/testnet/tx/9aebb47ebc08aa13010e424ae6ac2d6406f14cdac910aa883a60b81ed4cb6131

## 7. Reconciliation (internal ledger ↔ Horizon)
- Horizon observations matched: 4, unmatched: 0, missing: 0
- Escrow final state: funded 1990 XLM, released 1592 XLM, refunded 398 XLM

## 8. AgentOS — authority boundary demonstration
- Agent attempted settlement.release for 995 XLM → BLOCKED BY POLICY
- Reasons recorded: Operation settlement.release not in permittedOperations; Amount 9950000000 exceeds per-transaction limit 5000000000
- Agent attempted rfq.create above approval threshold → allowed, human approval required: true

## 9. Unused escrow remainder sweep
- No remainder: 1990 XLM fully accounted for (1592 XLM released + 398 XLM refunded)

---

## Accounts (all testnet, funded by friendbot)
- Buyer treasury (Helios Grid Ltd): `GBCZXGMWVWGUWNJUCODXOK2EVFFPWGXKFDVWNMOTWPQ7CDJ2CPZTJES2`
- Supplier treasury (AfriSolar Manufacturing): `GBCZGLIF7OYAVNR5IOMTR24YI42KLHUQ7EK6GR5NEQ7VAE654SGGZQAE`
- Escrow account: `GCXOGV5CEL5QYVGQVNO62NMKSP3ILUN3UEI7BOVEGFL4UKLCBNGARDN7`

Reproduce in-app: sign in as amina@heliosgrid.demo / pacterra-demo-2026 and inspect agreement, settlement, proof, audit trail.