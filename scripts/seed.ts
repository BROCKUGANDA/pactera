// PACTERRA seed — provisions the demonstration ecosystem on Stellar testnet.
// Creates three organizations (buyer / supplier / verifier), testnet-funded
// treasuries and attestation keys, supplier catalogue, an AgentOS procurement
// agent, and a second supplier for comparative quoting.
//
// Run: npm run db:seed

import { config } from "dotenv";
config();

import { prisma } from "../src/server/db";
import { hashPassword } from "../src/server/auth";
import { provisionTestnetAccount } from "../src/server/stellar/network";
import { registerAgent } from "../src/server/domains/agents";
import { toMinor } from "../src/lib/money";
import { audit } from "../src/server/audit";
import { randomToken } from "../src/server/crypto";

const DEMO_PASSWORD = "pacterra-demo-2026";

async function main() {
  console.log("── PACTERRA seed ────────────────────────────────────────");

  const existing = await prisma.organization.findUnique({ where: { slug: "helios-grid" } });
  if (existing) {
    console.log("Seed already applied — organizations exist. Use npm run demo for the journey.");
    return;
  }

  const passwordHash = await hashPassword(DEMO_PASSWORD);

  const mkUser = (email: string, name: string) =>
    prisma.user.create({ data: { email, passwordHash, name, avatarHue: Math.floor(Math.random() * 360) } });

  // ── Organizations & users ──
  const buyerUser = await mkUser("amina@heliosgrid.demo", "Amina Okonkwo");
  // Platform admin (administration environment) + segregation-of-duties approver.
  await prisma.user.update({ where: { id: buyerUser.id }, data: { platformRole: "ADMIN" } });
  const buyerApproverUser = await mkUser("ops@heliosgrid.demo", "David Otieno");
  const supplierUser = await mkUser("kofi@afrisolar.demo", "Kofi Mensah");
  const verifierUser = await mkUser("nadia@meridianinspect.demo", "Nadia Cherif");
  const supplier2User = await mkUser("joseph@savannapower.demo", "Joseph Mwangi");

  const buyerOrg = await prisma.organization.create({
    data: { name: "Helios Grid Ltd", slug: "helios-grid", kind: "BUYER", country: "Kenya", plan: "pro", subscriptionStatus: "active" },
  });
  const supplierOrg = await prisma.organization.create({
    data: { name: "AfriSolar Manufacturing", slug: "afrisolar", kind: "SUPPLIER", country: "Kenya", plan: "pro", subscriptionStatus: "active" },
  });
  const supplier2Org = await prisma.organization.create({
    data: { name: "Savanna Power Systems", slug: "savanna-power", kind: "SUPPLIER", country: "Tanzania", plan: "pro", subscriptionStatus: "active" },
  });
  const verifierOrg = await prisma.organization.create({
    data: { name: "Meridian Inspection Group", slug: "meridian-inspect", kind: "VERIFIER", country: "Kenya", plan: "pro", subscriptionStatus: "active" },
  });

  for (const [u, org, role, title] of [
    [buyerUser, buyerOrg, "OWNER", "Head of Procurement"],
    [buyerApproverUser, buyerOrg, "ADMIN", "Finance Approver (segregation of duties)"],
    [supplierUser, supplierOrg, "OWNER", "Export Sales Director"],
    [supplier2User, supplier2Org, "OWNER", "Managing Director"],
    [verifierUser, verifierOrg, "OWNER", "Lead Inspector"],
  ] as const) {
    await prisma.membership.create({ data: { userId: u.id, orgId: org.id, role, title } });
  }

  // ── Supplier profiles + catalogue ──
  await prisma.supplierProfile.create({
    data: {
      orgId: supplierOrg.id,
      summary: "Manufacturer of hybrid solar inverters, charge controllers and balance-of-system equipment. Exports across East Africa.",
      categories: JSON.stringify(["Solar equipment", "Electrical infrastructure"]),
      countries: JSON.stringify(["Kenya", "Tanzania", "Uganda", "Rwanda"]),
      leadTimeDays: 21,
      capacityNote: "400 inverters/month production capacity",
      verified: true,
      reliability: 92,
    },
  });
  await prisma.supplierProfile.create({
    data: {
      orgId: supplier2Org.id,
      summary: "Distributor of solar generation and storage equipment with regional warehousing in Dar es Salaam.",
      categories: JSON.stringify(["Solar equipment"]),
      countries: JSON.stringify(["Kenya", "Tanzania"]),
      leadTimeDays: 35,
      capacityNote: "Regional distributor, no manufacturing",
      verified: false,
      reliability: 74,
    },
  });

  await prisma.catalogItem.createMany({
    data: [
      { supplierOrgId: supplierOrg.id, sku: "AS-HINV-5K", name: "Hybrid solar inverter 5kW", description: "Grid-tie hybrid inverter, IP65, 5-year warranty", unitPriceMinor: toMinor("48.5"), currency: "XLM", leadTimeDays: 21 },
      { supplierOrgId: supplierOrg.id, sku: "AS-HINV-8K", name: "Hybrid solar inverter 8kW", description: "Three-phase hybrid inverter, IP65", unitPriceMinor: toMinor("72"), currency: "XLM", leadTimeDays: 28 },
      { supplierOrgId: supplier2Org.id, sku: "SP-HINV-5K", name: "Hybrid inverter 5kW (imported)", description: "Distributed unit, 3-year warranty", unitPriceMinor: toMinor("51.2"), currency: "XLM", leadTimeDays: 35 },
    ],
  });

  // ── Testnet treasuries + attestation keys (real friendbot funding) ──
  console.log("Provisioning Stellar testnet accounts (friendbot)…");
  const buyerTreasury = await provisionTestnetAccount(`treasury_${buyerOrg.id}`, `Operations treasury for ${buyerOrg.name}`);
  const supplierTreasury = await provisionTestnetAccount(`treasury_${supplierOrg.id}`, `Operations treasury for ${supplierOrg.name}`);
  const verifierTreasury = await provisionTestnetAccount(`treasury_${verifierOrg.id}`, `Operations treasury for ${verifierOrg.name}`);
  const feeTreasury = await provisionTestnetAccount("platform_fee_treasury", "PACTERRA platform fee treasury — protocol fee destination (SETTLEMENT_FEE_BPS)");
  await provisionTestnetAccount(`attest_${buyerOrg.id}`, `Attestation signing key for ${buyerOrg.name}`);
  await provisionTestnetAccount(`attest_${supplierOrg.id}`, `Attestation signing key for ${supplierOrg.name}`);
  await provisionTestnetAccount(`attest_${verifierOrg.id}`, `Attestation signing key for ${verifierOrg.name}`);

  for (const [orgId, addr, label] of [
    [buyerOrg.id, buyerTreasury.address, "Operations treasury"],
    [supplierOrg.id, supplierTreasury.address, "Operations treasury"],
  ] as const) {
    await prisma.treasuryAccount.create({
      data: { orgId, address: addr, label, kind: "OPERATIONS", isPlatformCustodial: true, keyRef: label === "Operations treasury" ? (orgId === buyerOrg.id ? buyerTreasury.keyRef : supplierTreasury.keyRef) : "" },
    });
  }
  await prisma.organization.update({ where: { id: buyerOrg.id }, data: { publicKey: buyerTreasury.address } });
  await prisma.organization.update({ where: { id: supplierOrg.id }, data: { publicKey: supplierTreasury.address } });
  await prisma.organization.update({ where: { id: verifierOrg.id }, data: { publicKey: verifierTreasury.address } });
  await prisma.treasuryAccount.create({
    data: { orgId: verifierOrg.id, address: verifierTreasury.address, label: "Operations treasury", kind: "OPERATIONS", isPlatformCustodial: true, keyRef: verifierTreasury.keyRef },
  });
  await prisma.treasuryAccount.create({
    data: { orgId: buyerOrg.id, address: feeTreasury.address, label: "Platform fee treasury", kind: "RESERVE", isPlatformCustodial: true, keyRef: feeTreasury.keyRef },
  });
  console.log(`Fee treasury:     ${feeTreasury.address} (protocol fees; PLATFORM_TREASURY_ADDRESS env overrides)`);
  console.log(`Buyer treasury:   ${buyerTreasury.address}`);
  console.log(`Supplier treasury: ${supplierTreasury.address}`);

  // ── AgentOS: procurement agent with a conservative policy ──
  const buyerActor = { type: "USER" as const, id: buyerUser.id, orgId: buyerOrg.id, role: "OWNER" as const };
  const agent = await registerAgent(
    {
      name: "Helios procurement agent",
      kind: "PROCUREMENT",
      note: "Demonstration agent — requests quotes within policy; cannot settle or approve.",
      policy: {
        maxTxAmountMinor: toMinor("500"),
        dailyBudgetMinor: toMinor("2000"),
        monthlyBudgetMinor: toMinor("20000"),
        approvedAssets: ["XLM"],
        approvedRecipients: [],
        permittedOperations: ["rfq.create", "supplier.search", "quote.request", "quote.evaluate"],
        approvalThresholdMinor: toMinor("200"),
        requiresHumanApproval: true,
        expiresAt: null,
      },
    },
    buyerActor
  );
  console.log(`Agent registered: ${agent.publicKey}`);

  // ── Platform integrations registry ──
  // Health probes may have already created these rows if the server booted
  // before seeding (probeIntegration upserts by key) — insert only missing.
  const integrationRows = [
      { key: "STELLAR_HORIZON", name: "Stellar Horizon", adapterKind: "rest", status: "UNKNOWN" },
      { key: "STELLAR_SOROBAN", name: "Stellar Soroban RPC", adapterKind: "jsonrpc", status: "UNKNOWN" },
      { key: "FRIENDBOT", name: "Testnet Friendbot", adapterKind: "rest", status: "UNKNOWN" },
      { key: "X402", name: "x402 Payment Protocol", adapterKind: "http-402", status: "UNKNOWN" },
      { key: "MPP", name: "Metered Payment Protocol", adapterKind: "streaming", status: "UNKNOWN" },
      { key: "ORACLE", name: "External Oracle", adapterKind: "rest", status: "UNKNOWN" },
      { key: "ERP", name: "ERP Connector", adapterKind: "rest", status: "UNKNOWN" },
      { key: "NOTIFICATIONS", name: "Notification Provider", adapterKind: "webhook", status: "UNKNOWN" },
  ];
  const existingIntegrations = new Set(
    (await prisma.integration.findMany({ select: { key: true } })).map((i) => i.key)
  );
  const missingIntegrations = integrationRows.filter((i) => !existingIntegrations.has(i.key));
  if (missingIntegrations.length > 0) {
    await prisma.integration.createMany({ data: missingIntegrations });
  }

  await audit({
    orgId: buyerOrg.id,
    actor: { type: "SYSTEM", id: "seed", orgId: buyerOrg.id },
    action: "platform.seeded",
    resourceType: "platform",
    resourceId: "seed",
    after: { buyer: buyerOrg.name, supplier: supplierOrg.name, verifier: verifierOrg.name },
  });

  console.log("────────────────────────────────────────────────────────");
  console.log(`Seed complete. Demo password for all users: ${DEMO_PASSWORD}`);
  console.log(`  Buyer     amina@heliosgrid.demo    (${buyerOrg.name}) [platform ADMIN]`);
  console.log(`  Approver  ops@heliosgrid.demo      (${buyerOrg.name}, ADMIN role)`);
  console.log(`  Supplier  kofi@afrisolar.demo      (${supplierOrg.name})`);
  console.log(`  Verifier  nadia@meridianinspect.demo (${verifierOrg.name})`);
  console.log(`  Supplier2 joseph@savannapower.demo (${supplier2Org.name})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

export const SEED_TOKEN = randomToken; // keep import used
