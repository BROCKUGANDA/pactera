#!/usr/bin/env bash
# Build all PACTERRA contract wasms in dependency order.
# Tier (i)   leaf contracts (no cross-contract imports)
# Tier (ii)  obligation_controller + evidence_registry (import registry wasm)
# Tier (iii) escrow_vault (imports registry+policy+controller+fee wasms)
# Cross-contract imports at compile time read
# target/wasm32v1-none/release/pacterra_<name>.wasm, so tiers must
# build in this order and a stale tier-(i) wasm breaks tier (ii)/(iii).
set -euo pipefail
cd "$(dirname "$0")"

if ! rustup target list --installed | grep -qx 'wasm32v1-none'; then
  rustup target add wasm32v1-none
fi

# soroban-sdk 30 refuses wasm builds unless the Stellar CLI (v30+) signals via
# this env var (normally set by `stellar contract build`). The CLI is installed
# in Phase 3; until then the scripts assert the baseline version themselves.
export STELLAR_CLI_VERSION="${STELLAR_CLI_VERSION:-30.0.1}"

echo "== Tier (i): leaf contracts =="
cargo build --release --target wasm32v1-none \
  -p pacterra-agreement-registry \
  -p pacterra-authorization-policy \
  -p pacterra-fee-router

echo "== Tier (ii): controller + evidence registry =="
cargo build --release --target wasm32v1-none \
  -p pacterra-obligation-controller \
  -p pacterra-evidence-registry

echo "== Tier (iii): escrow vault =="
cargo build --release --target wasm32v1-none \
  -p pacterra-escrow-vault

echo "Built wasms:"
ls target/wasm32v1-none/release/pacterra_*.wasm
