#!/bin/sh
# First boot: provision testnet accounts + secrets into /state/.env (volume),
# then link it as /app/.env. Subsequent boots reuse the persisted env.
set -e
if [ ! -f /state/.env ]; then
  echo "[paid-api] no env found — running first-boot setup (friendbot accounts)…"
  npm run setup
  cp .env /state/.env
  echo "[paid-api] setup complete. NOTE: fund the payer with testnet USDC via the Circle faucet (address printed above) before purchases can settle."
fi
cp /state/.env .env
exec npx tsx src/server.ts
