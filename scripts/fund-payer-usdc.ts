// Fund the paid-API payer with testnet USDC via SDEX path payment
// (XLM -> USDC strict receive). Preferred path is the Circle faucet
// (https://faucet.circle.com); this script is the automated fallback when a
// testnet order book path exists. Reads PAYER_SECRET from apps/paid-api/.env
// (never printed). Usage: npx tsx scripts/fund-payer-usdc.ts [usdcAmount]

import { config } from "dotenv";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
config({ path: join(root, ".env") });
config({ path: join(root, "apps/paid-api/.env") });

import { Horizon, Keypair, Operation, Asset, TransactionBuilder, BASE_FEE, Networks } from "@stellar/stellar-sdk";

const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

async function main() {
  const secret = process.env.PAYER_SECRET ?? "";
  if (!secret.startsWith("S")) {
    throw new Error("PAYER_SECRET not found in apps/paid-api/.env — run the sidecar setup first");
  }
  const payer = Keypair.fromSecret(secret);
  const usdcAmount = process.argv[2] ?? "2";
  const horizon = new Horizon.Server(process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org");
  const account = await horizon.loadAccount(payer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: "100",
        destination: payer.publicKey(),
        destAsset: new Asset("USDC", USDC_ISSUER),
        destAmount: usdcAmount,
        path: [],
      })
    )
    .setTimeout(120)
    .build();
  tx.sign(payer);
  const result = await horizon.submitTransaction(tx);
  console.log(`funded payer with ${usdcAmount} USDC via SDEX path payment: ${result.hash}`);
  void readFileSync; // (kept import for parity with sidecar setup tooling)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  console.error("Fallback: fund via https://faucet.circle.com (Stellar testnet) manually.");
  process.exit(1);
});
