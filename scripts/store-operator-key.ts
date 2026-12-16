// Store the Soroban operator secret (CLI identity `pacterra-operator`) into
// DevVault (AES-256-GCM at rest, DATA_ENCRYPTION_KEY). The secret is read
// from the CLI keystore via subprocess stdout — never printed, never logged.
// Prints only the public address.
// VPS provisioning: pipe the secret machine-to-machine instead —
//   stellar keys secret pacterra-operator | ssh host \
//     'docker compose exec -T -e STELLAR_OPERATOR_SECRET="$(cat)" app npx tsx scripts/store-operator-key.ts'
// (STELLAR_OPERATOR_SECRET env override; the secret never transits logs.)

import { config } from "dotenv";
config();

import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { prisma } from "../src/server/db";
import { encryptSecret } from "../src/server/crypto";
import { env } from "../src/server/config";

async function main() {
  const cliPath = process.env.STELLAR_CLI_PATH ?? join(homedir(), ".stellar-cli", "stellar.exe");
  const secret =
    (process.env.STELLAR_OPERATOR_SECRET ?? "").trim() ||
    execFileSync(cliPath, ["keys", "secret", "pacterra-operator"], {
      encoding: "utf8",
    }).trim();
  if (!secret.startsWith("S")) {
    throw new Error("CLI did not return a Stellar secret key for pacterra-operator");
  }
  const keypair = Keypair.fromSecret(secret);
  const encrypted = encryptSecret(secret, env.DATA_ENCRYPTION_KEY);
  await prisma.devVault.upsert({
    where: { ref: "soroban-operator" },
    create: {
      ref: "soroban-operator",
      encrypted,
      note: "[TESTNET ONLY] Soroban operator / contract admin (CLI identity pacterra-operator)",
    },
    update: {
      encrypted,
      note: "[TESTNET ONLY] Soroban operator / contract admin (CLI identity pacterra-operator)",
    },
  });
  console.log(`operator stored in DevVault (ref soroban-operator), address ${keypair.publicKey()}`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await prisma.$disconnect();
  process.exit(1);
});
