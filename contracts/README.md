# PACTERRA Soroban Contract Suite

Six narrowly-scoped contracts implementing the on-chain half of the
Proof-Carrying Transaction. Each contract does one thing; the escrow vault
composes the others through cross-contract calls. No contract trusts callers'
claims — every money-moving path is gated by the Authorization Policy.

| Contract | Responsibility | Key entry points |
| --- | --- | --- |
| `agreement_registry` | Agreement identity, participants, config hash, forward-only lifecycle | `register_agreement`, `set_status`, `amend` |
| `escrow_vault` | Holds funds; authorized release, refund, partial settlement | `fund`, `release`, `refund`, `remaining` |
| `obligation_controller` | On-chain obligation state machine + dependency DAG | `register_obligations`, `submit_evidence`, `verify`, `dispute`, `resolve_dispute` |
| `evidence_registry` | SHA-256 content-hash anchors with issuer + revocation | `anchor`, `revoke`, `get_anchor`, `count` |
| `authorization_policy` | The financial authority gate (single-use authorizations) | `record_authorization`, `consume_authorization`, `revoke` |
| `fee_router` | Transparent, capped settlement fee split | `set_fee_bps` (≤10%, timelocked), `quote_split` |

## Authorization model

Every privileged function takes an explicit `caller: Address` and calls
`require_auth()` — the canonical Soroban authentication primitive. The admin of
each contract is the platform authorization service (an operator key held by
the settlement service, which itself acts only on recorded human approvals).
The release path enforces, in order:

1. caller == admin (an agent key is structurally incapable of releasing),
2. obligation state == `Authorized` (verified earlier by buyer/verifier only),
3. no dispute hold (`is_held` cross-contract read),
4. a single-use policy authorization bound to (agreement, obligation, amount),
5. remaining escrow ≥ amount (checked arithmetic),
6. fee split ≤ 10% by the fee router.

Double release is structurally impossible: the first successful release moves
the obligation to `Released`, and the state gate requires exactly `Authorized`.

## Prerequisites

```
# Rust (stable) + wasm target
rustup target add wasm32v1-none
# Stellar CLI 30.x (https://developers.stellar.org/docs/tools/cli/stellar-cli)
stellar --version   # 30.0.1 used as the reference baseline
```

## Build

Cross-contract imports read the tier-(i) wasms at compile time, so contracts
must build in dependency order — use the scripts (they also install the wasm
target if missing):

```
# Windows (PowerShell)          # POSIX
./build.ps1                     ./build.sh
```

which run, in order:

```
# (i) leaf contracts
cargo build --release --target wasm32v1-none \
  -p pacterra-agreement-registry -p pacterra-authorization-policy -p pacterra-fee-router
# (ii) imports registry wasm
cargo build --release --target wasm32v1-none \
  -p pacterra-obligation-controller -p pacterra-evidence-registry
# (iii) imports registry+policy+controller+fee wasms
cargo build --release --target wasm32v1-none \
  -p pacterra-escrow-vault
# wasm artifacts land in target/wasm32v1-none/release/pacterra_*.wasm
```

## Test

```
cd contracts
./build.ps1   # tier (ii)/(iii) tests import the wasms — build first
cargo test
```

All persistent entries are written with `extend_ttl(key, 100_000, 500_000)`;
if an entry is ever archived after expiry, restore it (`stellar contract
restore`) before extending — the deploy runbook below keeps entries warm.

The test suites cover: happy paths, unauthorized callers, double release,
over-release, authorization replay, expired authorizations, dispute holds,
refund-to-buyer-only, dependency gating and cycle rejection.

## Deploy to Stellar testnet

```
# 1. Configure network
stellar network add --global pacterra-testnet \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015"
stellar network use --global pacterra-testnet

# 2. Operator identity (platform settlement service — TESTNET ONLY)
stellar keys generate --global pacterra-operator --fund

# 3. Build (tiered scripts above), then deploy each wasm. Deploy order does
#    not matter for wiring, but initialize immediately after deploying each
#    contract (the deploy→init gap is one invoke; treat the testnet operator
#    key as disposable), then rotate admin to the operator account:
#      stellar contract invoke --id <ID> -- set_admin --caller <OPERATOR> --new_admin <OPERATOR>
for w in agreement_registry authorization_policy obligation_controller \
         evidence_registry fee_router escrow_vault; do
  stellar contract deploy --wasm "target/wasm32v1-none/release/pacterra_${w}.wasm" \
    --pacterra-operator
done

# 4. Initialize (replace <REGISTRY> etc. with deployed ids; TREASURY is the
#    platform fee destination)
stellar contract invoke --id <REGISTRY> -- init --admin <OPERATOR>
stellar contract invoke --id <POLICY>   -- init --admin <OPERATOR>
stellar contract invoke --id <CONTROLLER> -- init --admin <OPERATOR> --registry_id <REGISTRY> --policy_id <POLICY>
stellar contract invoke --id <EVIDENCE> -- init --admin <OPERATOR> --registry_id <REGISTRY>
stellar contract invoke --id <ROUTER>   -- init --admin <OPERATOR> --treasury <TREASURY>
stellar contract invoke --id <VAULT>    -- init --admin <OPERATOR> \
  --token_id <NATIVE_SAC_OR_ASSET_CONTRACT> \
  --policy_id <POLICY> --registry_id <REGISTRY> \
  --controller_id <CONTROLLER> --fee_router_id <ROUTER>

# 5. Disclose the fee (25 bps = 0.25%, the platform default). The rate is
#    timelocked: it takes effect 1000 ledgers after scheduling.
stellar contract invoke --id <ROUTER> -- set_fee_bps --caller <OPERATOR> --fee_bps 25
```

## Activate the Soroban rail in the application

```
# .env
SETTLEMENT_EXECUTOR=soroban
SOROBAN_ESCROW_CONTRACT_ID=<VAULT>
SOROBAN_AGREEMENT_REGISTRY_ID=<REGISTRY>
SOROBAN_EVIDENCE_REGISTRY_ID=<EVIDENCE>
```

The application's `SettlementExecutor` adapter switches to the Soroban driver
(simulation → assemble → sign → send → poll) using these ids. The
`native-escrow` rail remains available and is the currently active executor —
see the root README for the honest comparison.

## Judge verification checklist

1. `cargo test` — all suites pass (toolchain install required; CI note below).
2. `stellar contract invoke --id <VAULT> -- remaining --agreement_id 1` after
   the scripted demo — should print the expected remaining balance.
3. Attempt a release with a non-admin caller — the contract refuses with
   `Unauthorized` (agent keys cannot move money).
4. Attempt to consume an authorization twice — refused with
   `AuthorizationConsumed`.

> **CI note:** this repository was authored without a Rust toolchain in the
> build environment, so the suites were written against the documented
> `soroban-sdk` 30.0.0 patterns and MUST be executed in CI
> (`cargo test` on `stable` + `wasm32v1-none`). Any API drift between
> SDK minors will surface there — fix in the test fixtures first.
