#!/usr/bin/env bash
# PACTERRA Soroban testnet deployment — six contracts, tiered order.
# Prereqs: contracts/target/wasm32v1-none/release/*.wasm built (contracts/build.ps1|sh),
# Stellar CLI 30.0.1 identity `pacterra-operator` funded on testnet,
# network `pacterra-testnet` configured + default.
# Prints all six contract ids (C…) for .env. Secrets never printed.
set -euo pipefail

STELLAR="${STELLAR_CLI_PATH:-${HOME:-/c/Users/HP}/.stellar-cli/stellar.exe}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
WASM="contracts/target/wasm32v1-none/release"
OPERATOR="$($STELLAR keys public-key pacterra-operator | tail -1)"
TOKEN_ID="CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC" # testnet native XLM SAC

echo "operator: $OPERATOR"
echo "token (testnet native XLM SAC): $TOKEN_ID"

deploy() {
  local name="$1"
  local out
  out="$($STELLAR contract deploy --wasm "$WASM/pacterra_${name}.wasm" --source-account pacterra-operator --optimize=false 2>&1)"
  echo "$out" | tail -2 >&2
  echo "$out" | grep -oE 'C[A-Z2-7]{55}' | tail -1
}

invoke() {
  local id="$1"; shift
  "$STELLAR" contract invoke --id "$id" --source-account pacterra-operator -- "$@" 2>&1 | tail -3
}

REGISTRY=$(deploy agreement_registry)
invoke "$REGISTRY" init --admin "$OPERATOR"
echo "REGISTRY=$REGISTRY"

POLICY=$(deploy authorization_policy)
invoke "$POLICY" init --admin "$OPERATOR"
echo "POLICY=$POLICY"

FEE=$(deploy fee_router)
invoke "$FEE" init --admin "$OPERATOR" --treasury "$OPERATOR"
echo "FEE_ROUTER=$FEE"

EVIDENCE=$(deploy evidence_registry)
invoke "$EVIDENCE" init --admin "$OPERATOR" --registry_id "$REGISTRY"
echo "EVIDENCE=$EVIDENCE"

CONTROLLER=$(deploy obligation_controller)
invoke "$CONTROLLER" init --admin "$OPERATOR" --registry_id "$REGISTRY" --policy_id "$POLICY"
echo "CONTROLLER=$CONTROLLER"

VAULT=$(deploy escrow_vault)
invoke "$VAULT" init --admin "$OPERATOR" --token_id "$TOKEN_ID" --policy_id "$POLICY" --registry_id "$REGISTRY" --controller_id "$CONTROLLER" --fee_router_id "$FEE"
echo "VAULT=$VAULT"

invoke "$FEE" set_fee_bps --caller "$OPERATOR" --fee_bps 25
echo "fee scheduled: 25bps (timelock +1000 ledgers)"

echo "---"
echo "SOROBAN_AGREEMENT_REGISTRY_ID=$REGISTRY"
echo "SOROBAN_POLICY_CONTRACT_ID=$POLICY"
echo "SOROBAN_FEE_ROUTER_CONTRACT_ID=$FEE"
echo "SOROBAN_EVIDENCE_REGISTRY_ID=$EVIDENCE"
echo "SOROBAN_CONTROLLER_CONTRACT_ID=$CONTROLLER"
echo "SOROBAN_ESCROW_CONTRACT_ID=$VAULT"
echo "OPERATOR_ADDRESS=$OPERATOR"
