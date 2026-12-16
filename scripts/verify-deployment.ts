// Deployment verification — judge/clean-room checklist as code.
// Checks (names only for secrets, never values):
//   1. Required env keys present
//   2. Soroban RPC health
//   3. Horizon reachable
//   4. Escrow/treasury accounts load on-chain
//   5. Soroban vault `remaining` answers for every registered agreement
// Exit 1 if any check FAILs.

import { config } from "dotenv";
config();

import { prisma } from "../src/server/db";
import { env } from "../src/server/config";
import { soroban, getAccountBalance, preloadDevKeys } from "../src/server/stellar/network";
import { sorobanRail } from "../src/server/stellar/executor";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function main() {
  await preloadDevKeys();
  console.log("── PACTERRA deployment verification ─────────────────────");

  // PLATFORM_TREASURY_ADDRESS is optional: the seeded treasury accounts are
  // verified against Horizon below regardless of the env override.
  const requiredEnv: [string, string][] = [
    ["DATABASE_URL", env.DATABASE_URL],
    ["DATA_ENCRYPTION_KEY", env.DATA_ENCRYPTION_KEY],
    ["WORKER_TOKEN", env.WORKER_TOKEN],
    ["SETTLEMENT_EXECUTOR", env.SETTLEMENT_EXECUTOR],
  ];
  for (const [name, value] of requiredEnv) check(`env ${name} present`, !!value);
  if (env.SETTLEMENT_EXECUTOR === "soroban") {
    const ids: [string, string][] = [
      ["SOROBAN_ESCROW_CONTRACT_ID", env.SOROBAN_ESCROW_CONTRACT_ID],
      ["SOROBAN_AGREEMENT_REGISTRY_ID", env.SOROBAN_AGREEMENT_REGISTRY_ID],
      ["SOROBAN_POLICY_CONTRACT_ID", env.SOROBAN_POLICY_CONTRACT_ID],
      ["SOROBAN_CONTROLLER_CONTRACT_ID", env.SOROBAN_CONTROLLER_CONTRACT_ID],
      ["SOROBAN_FEE_ROUTER_CONTRACT_ID", env.SOROBAN_FEE_ROUTER_CONTRACT_ID],
      ["SOROBAN_EVIDENCE_REGISTRY_ID", env.SOROBAN_EVIDENCE_REGISTRY_ID],
    ];
    for (const [name, value] of ids) check(`env ${name} present`, !!value);
  }

  try {
    const health = await soroban().getHealth();
    check("Soroban RPC getHealth", health.status === "healthy", `latestLedger=${health.latestLedger}`);
  } catch (err) {
    check("Soroban RPC getHealth", false, err instanceof Error ? err.message.slice(0, 160) : "unreachable");
  }

  const escrows = await prisma.escrowAccount.findMany({ take: 20, select: { address: true, agreementId: true } });
  // Escrow accounts are provisioned lazily at funding time: zero rows on a
  // freshly seeded DB is expected (run the demo); provisioned-but-unloadable
  // accounts are a failure.
  let horizonOk = true;
  for (const escrow of escrows.slice(0, 5)) {
    const balance = await getAccountBalance(escrow.address).catch(() => null);
    if (!balance?.exists) horizonOk = false;
  }
  check(
    "Horizon escrow accounts load",
    horizonOk,
    escrows.length > 0 ? `${escrows.length} escrow account(s) in DB` : "none provisioned yet — run npm run demo"
  );

  const treasuries = await prisma.treasuryAccount.findMany({ take: 10, select: { address: true } });
  let treasuryOk = treasuries.length > 0;
  for (const t of treasuries.slice(0, 5)) {
    const balance = await getAccountBalance(t.address).catch(() => null);
    if (!balance?.exists) treasuryOk = false;
  }
  check("Horizon treasury accounts load", treasuryOk, `${treasuries.length} treasury account(s) in DB`);

  if (env.SETTLEMENT_EXECUTOR === "soroban") {
    const registered = await prisma.agreement.findMany({
      where: { contractId: { not: null }, executor: "soroban" },
      select: { id: true, reference: true, contractId: true },
      take: 20,
    });
    for (const agreement of registered) {
      try {
        const remaining = await sorobanRail().remaining(agreement.contractId as number);
        check(`vault remaining ${agreement.reference}`, true, `${remaining} minor units remain`);
      } catch (err) {
        check(`vault remaining ${agreement.reference}`, false, err instanceof Error ? err.message.slice(0, 160) : "call failed");
      }
    }
    if (registered.length === 0) check("vault remaining (no registered agreements yet)", true, "run the demo to register one");
  }

  console.log("────────────────────────────────────────────────────────");
  console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
