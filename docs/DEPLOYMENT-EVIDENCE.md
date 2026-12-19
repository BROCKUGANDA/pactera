# PACTERRA — Stellar Testnet Deployment Evidence

Generated: 2026-12-18T23:43:32.445Z
Network: Stellar TESTNET (passphrase `Test SDF Network ; September 2015`, Protocol 30)
Executor: soroban rail — every settlement instruction below is a REAL Stellar testnet transaction (native payments or Soroban vault calls, labelled per step).

## Soroban deployment (Stellar testnet)
- Agreement Registry: CD6KPIV5GNHUBD4XMPVNZQTWBATD7D2CXO43KK76FNHWLWWCTW4F6ML6
- Authorization Policy: CD7HUSFFPUDSCGF5LBOUYFR7XPN6N52D24755FT4P2RQOVBHDGTVAVCU
- Obligation Controller: CAJNS5SCARMNYNVHC6IJR6GUUGW5X5LSZESPVH3AU67ZZHDQBLE4YXK3
- Evidence Registry: CCL4BEYAXU3ALEYEHGV3XRIJEBNM2A4FK2FHYNHHRA24DIAIF6XRESNA
- Fee Router: CC5UKQ4KX2KOUYBEQRU6ADP2P6ILBRGDTFNE6XEDVJHHU7SIUP4ZT5YI (25bps scheduled)
- Escrow Vault: CA65CZHQACGBC26WF2TMREJBYGQGRX6MYVW2LZKPM4XWF4HIXP7K4FHM (token: testnet native XLM SAC CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC)

## 1. Procurement
- Request RFQ-PQLD-2446 opened by Helios Grid Ltd (budget 2200 XLM)
- Quote from AfriSolar Manufacturing: 1990 XLM / 24d
- Quote from Savanna Power Systems: 2075 XLM / 16d
- Comparative analysis (advisory): Savanna Power Systems 98, AfriSolar Manufacturing 87 — methodology disclosed in-product
- Buyer awards AfriSolar Manufacturing (manufacturing capability outweighs the 16-day lead advantage; scores are advisory only)
- Purchase order PO-T0PD-2656 issued to AfriSolar Manufacturing

## 2. Agreement
- PT-2026-PNHU created: 1990 XLM across 3 milestones (30/50/20), verifier Meridian Inspection Group
- Submitted for acceptance; buyer and supplier accepted → ACTIVE

## 3. Funding (Stellar testnet transactions)
- Escrow account provisioned: GBLR7R5VZ6LPVU4DRTI7G2M3VBSB6XM5UNN7FNKVRDTEJNIU4S7Z66XW (Soroban Escrow Vault contract)
- FUNDING tx: 609272b8ad360ab67a20f3f1bfee8162bfad20cc95af85eb3669d4fa55886a9c — 1990 XLM buyer → escrow
  Explorer: https://stellar.expert/explorer/testnet/tx/609272b8ad360ab67a20f3f1bfee8162bfad20cc95af85eb3669d4fa55886a9c

## 4. Milestone M1 — dispatch (evidence → verification → release)
- Supplier submitted proof bundle (completeness 100%)
- Buyer verified the bundle → obligation VERIFIED
- Integrity check: hash VALID, signature VALID (ed25519, issuer attestation key)
- Release eligibility: ELIGIBLE (6/6 checks pass)
- RELEASE tx: d3dfac7f6497db573496c9bc40794029e68ea31252dd140d266f687c3d5bd4f8 — 597 XLM escrow → AfriSolar Manufacturing
  Explorer: https://stellar.expert/explorer/testnet/tx/d3dfac7f6497db573496c9bc40794029e68ea31252dd140d266f687c3d5bd4f8

## 5. Milestone M2 — delivery with dispute and recovery
- Buyer opened dispute cmxtmyuk… on M2 only — M3 and other agreements unaffected (scoped hold)
- Independent reviewer assigned: Meridian Inspection Group → UNDER_REVIEW (milestone ON_HOLD)
- Verifier resolved: RELEASE (remedy agreed) → creates RELEASE approval for buyer
- M2 eligibility after resolution: ELIGIBLE — RELEASE tx: 1459378094ffa5c5b9be0873b170f0701360505a33db354241581e95f2e694f6 — 995 XLM
  Explorer: https://stellar.expert/explorer/testnet/tx/1459378094ffa5c5b9be0873b170f0701360505a33db354241581e95f2e694f6

## 6. Milestone M3 — specification dispute resolved by authorized refund
- Verifier resolved: REFUND → REFUND approval lands in the buyer's inbox
- REFUND tx: 59564bf54bab4d5da3bed60cfa751e79af0ae9fdc95e9400c3aa4eee1d565863 — 398 XLM escrow → buyer treasury (authorized via dispute resolution + REFUND approval)
  Explorer: https://stellar.expert/explorer/testnet/tx/59564bf54bab4d5da3bed60cfa751e79af0ae9fdc95e9400c3aa4eee1d565863

## 7. Reconciliation (internal ledger ↔ Horizon)
- Horizon observations matched: 4, unmatched: 0, missing: 0
- Escrow final state: funded 1990 XLM, released 1592 XLM, refunded 398 XLM

## 8. Replay protection
- Replay of the confirmed M1 release rejected: Instruction already confirmed

## 9. AgentOS — authority boundary demonstration
- Agent attempted settlement.release for 995 XLM → BLOCKED BY POLICY
- Reasons recorded: Operation settlement.release not in permittedOperations; Amount 9950000000 exceeds per-transaction limit 5000000000
- Agent attempted rfq.create above approval threshold → allowed, human approval required: true

## 10. Unused escrow remainder sweep
- No remainder: 1990 XLM fully accounted for (1592 XLM released + 398 XLM refunded)

---

## Accounts (all testnet, funded by friendbot)
- Buyer treasury (Helios Grid Ltd): `GBAJT2LVU4W6Q4R2XRAGR3APPDCCHZHGMJC7CFUREBPO2XVLGGSTSOYF`
- Supplier treasury (AfriSolar Manufacturing): `GAYYD4Q75ECU6MVEMXGIIRRUGDTPTYNGRYXMYQQ6WHLDOKMT5HSGTHUD`
- Escrow account: `GBLR7R5VZ6LPVU4DRTI7G2M3VBSB6XM5UNN7FNKVRDTEJNIU4S7Z66XW`

Reproduce in-app: sign in as amina@heliosgrid.demo / pacterra-demo-2026 and inspect agreement, settlement, proof, audit trail.