# Smart Account Kit / passkey accounts — evaluation

Status: **evaluated, not adopted** (re-check before any adoption). Date: 2026-12-19.

## Context

PACTERRA already ships WebAuthn passkey sign-in (`src/server/domains/passkeys.ts`,
`@simplewebauthn/*`) over the existing session model, with password fallback, plus
Freighter wallet connection for Stellar signing. The question is whether to move
account authorization to a Smart Account Kit (passkey-controlled smart accounts,
delegated authorization, session keys for agents) on Soroban.

## Evaluation criteria

| Criterion | Why it matters here |
| --- | --- |
| Independent security audit | Financial infrastructure; passkey/account-abstraction bugs are key-loss bugs. The repo's rule is: unaudited signing paths never hold production value. |
| Delegated authorization semantics | AgentOS needs scoped, revocable agent authority. Delegation must be enforceable on-chain, not just in the app. |
| Key recovery | Passkey loss must not strand escrow releases. Recovery flows need their own threat model. |
| Browser/platform support | Demo users include judges on arbitrary machines; password fallback must stay. |
| Cost per operation | Soroban fees per auth verification; disclosed to users before settlement. |
| Custody model fit | Current testnet rail uses custodial testnet keys server-side; smart accounts move authority client-side, changing the threat model. |

## Decision

1. **Keep WebAuthn passkeys + password fallback** for account access. They are
   standard, widely supported and already covered by session security controls.
2. **Do not adopt Smart Account Kit for value-bearing flows** until its client
   kits have completed a public audit. Audit status is external and changes;
   verify it at adoption time rather than trusting this document.
3. **Agents stay app-layer authorized** (AgentOS policy engine) with human
   approval for consequential settlement actions. On-chain delegation is a
   future enhancement only after the audit criterion is met.
4. Re-evaluate when: public audit is published, recovery UX is specified, and a
   cost benchmark for PACTERRA's release/refund operations exists.

## Anti-goals

- Never store seed phrases, passkey private material or signing secrets in app
  tables, logs, prompts or analytics (unchanged rule).
- Never let an agent's delegation override the settlement domain's human
  approval requirement.
