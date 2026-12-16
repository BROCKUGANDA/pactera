// One-time testnet setup for the paid-API sidecar:
//   1. Generate recipient + payer keypairs (written to .env, never printed)
//   2. Friendbot-fund both with XLM
//   3. Add USDC trustlines to both (Circle testnet issuer)
// Step 4 is manual (web captcha, cannot be scripted): fund the payer with
// testnet USDC at https://faucet.circle.com (Stellar testnet) — the script
// prints the payer address and faucet URL, then exits.

import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Horizon, Keypair, Networks, Operation, Asset, TransactionBuilder, BASE_FEE } from "@stellar/stellar-sdk";

const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const horizon = new Horizon.Server(process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org");

async function addUsdcTrustline(kp: Keypair): Promise<void> {
  const account = await horizon.loadAccount(kp.publicKey());
  const already = account.balances.some(
    (b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER
  );
  if (already) return;
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.changeTrust({ asset: new Asset("USDC", USDC_ISSUER) }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
}

async function main() {
  const envPath = fileURLToPath(new URL("../.env", import.meta.url));
  const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const has = (k: string) => new RegExp(`^${k}=.+`, "m").test(existing);

  // STELLAR_RECIPIENT in .env is a PUBLIC key (setup never persisted its secret):
  // reruns reuse it and skip trustline re-add (already provisioned first run).
  const existingRecipient = has("STELLAR_RECIPIENT")
    ? (existing.match(/^STELLAR_RECIPIENT=(.+)$/m)?.[1] ?? "").trim()
    : "";
  const recipientFromEnv: Keypair | null = existingRecipient.startsWith("S")
    ? Keypair.fromSecret(existingRecipient)
    : null;
  const recipient = recipientFromEnv ?? Keypair.random();
  const recipientPublic = existingRecipient.startsWith("G") ? existingRecipient : recipient.publicKey();
  const payer = has("PAYER_SECRET")
    ? Keypair.fromSecret((existing.match(/^PAYER_SECRET=(.+)$/m)?.[1] ?? "").trim())
    : Keypair.random();
  // Dedicated self-facilitator account (pays settlement network fees; must
  // differ from payer — the facilitator safety checks reject payer==facilitator).
  const facilitator = has("FACILITATOR_SECRET")
    ? Keypair.fromSecret((existing.match(/^FACILITATOR_SECRET=(.+)$/m)?.[1] ?? "").trim())
    : Keypair.random();

  console.log("Funding accounts with testnet XLM (friendbot)…");
  for (const kp of [recipientFromEnv ? recipient : recipient, payer, facilitator]) {
    try {
      await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
    } catch {
      // already funded — continue
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));

  console.log("Adding USDC trustlines…");
  // Add the recipient trustline whenever we hold its secret: fresh keypair
  // (first run) or secret persisted in env. Skip only when env carries a
  // public-only recipient whose secret is unknown (rerun case).
  if (recipient.publicKey() === recipientPublic) {
    await addUsdcTrustline(recipient);
  }
  await addUsdcTrustline(payer);

  const lines = existing.trimEnd() ? existing.trimEnd().split("\n") : [];
  const setLine = (key: string, value: string) => {
    const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (idx >= 0) lines[idx] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  };
  setLine("STELLAR_RECIPIENT", recipientPublic);
  setLine("PAYER_SECRET", payer.secret());
  setLine("FACILITATOR_SECRET", facilitator.secret());
  if (!has("MPP_SECRET_KEY")) {
    const { randomBytes } = await import("node:crypto");
    setLine("MPP_SECRET_KEY", randomBytes(32).toString("base64"));
  }
  if (!has("X402_NETWORK")) setLine("X402_NETWORK", "stellar:testnet");
  // Default: in-process self-facilitation (no hosted dependency). To use a
  // hosted facilitator instead, set FACILITATOR_URL to its URL after setup.
  setLine("FACILITATOR_URL", "self");
  writeFileSync(envPath, lines.join("\n") + "\n");

  console.log("");
  console.log("Setup written to apps/paid-api/.env (secrets not printed).");
  console.log("");
  console.log("LAST MANUAL STEP: fund the payer with testnet USDC:");
  console.log("  1. Open https://faucet.circle.com");
  console.log("  2. Select Stellar testnet");
  console.log(`  3. Paste payer address: ${payer.publicKey()}`);
  console.log("Then start the sidecar: npm --prefix apps/paid-api run dev");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
