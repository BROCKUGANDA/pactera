// ─────────────────────────────────────────────────────────────────────────────
// Treasury — balance visibility (on-chain observed vs internal projection),
// exposure, scheduled payments, reconciliation summary.
//
// The two ledgers are NEVER conflated:
//   on-chain balances: observed from Horizon at query time
//   internal projections: computed from PaymentInstructions + escrow state
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import type { Actor } from "@/server/rbac";
import { getAccountBalance, provisionTestnetAccount } from "@/server/stellar/network";
import { addMinor, cmpMinor, formatMinor, subMinor } from "@/lib/money";
import { z } from "zod";

export async function provisionTreasury(orgId: string, label: string, actor: Actor, ip?: string): Promise<{ address: string }> {
  const existing = await prisma.treasuryAccount.findFirst({ where: { orgId, kind: "OPERATIONS" } });
  if (existing) return { address: existing.address };
  const provisioned = await provisionTestnetAccount(`treasury_${orgId}`, `Operations treasury for org ${orgId}`);
  const account = await prisma.treasuryAccount.create({
    data: {
      orgId,
      address: provisioned.address,
      label,
      kind: "OPERATIONS",
      isPlatformCustodial: true,
      keyRef: provisioned.keyRef,
    },
  });
  await prisma.organization.update({ where: { id: orgId }, data: { publicKey: provisioned.address } });
  await audit({
    orgId, actor, action: "treasury.provisioned",
    resourceType: "treasury_account", resourceId: account.id,
    after: { address: provisioned.address, label },
    ip,
  });
  // Register attestation signing key for evidence signatures.
  await provisionTestnetAccount(`attest_${orgId}`, `Attestation signing key for org ${orgId}`);
  return { address: provisioned.address };
}

export interface TreasuryBalance {
  address: string;
  label: string;
  kind: string;
  onChainMinor: string;
  onChainDisplay: string;
  exists: boolean;
}

export async function treasuryBalances(orgId: string): Promise<{
  balances: TreasuryBalance[];
  projectionMinor: string;
  projectionDisplay: string;
  exposureMinor: string;
  exposureDisplay: string;
  disclosure: string;
}> {
  const accounts = await prisma.treasuryAccount.findMany({ where: { orgId } });
  const balances: TreasuryBalance[] = [];
  let onChainTotal = "0";
  for (const account of accounts) {
    const observed = await getAccountBalance(account.address);
    balances.push({
      address: account.address,
      label: account.label,
      kind: account.kind,
      onChainMinor: observed.availableMinor,
      onChainDisplay: `${formatMinor(observed.availableMinor, "XLM")} XLM`,
      exists: observed.exists,
    });
    onChainTotal = addMinor(onChainTotal, observed.availableMinor);
  }

  // Internal projection: treasury balance minus committed escrow funding that
  // hasn't been submitted yet — computed from instructions in CREATED/FAILED state.
  const pendingOutflows = await prisma.paymentInstruction.findMany({
    where: { orgId, direction: { in: ["FUND", "RELEASE", "REFUND"] }, status: { in: ["CREATED", "FAILED"] } },
  });
  let pendingOutflowMinor = "0";
  for (const p of pendingOutflows) pendingOutflowMinor = addMinor(pendingOutflowMinor, p.amountMinor);

  // Exposure: outstanding obligations across funded agreements not yet released.
  const agreements = await prisma.agreement.findMany({
    where: { OR: [{ orgId }, { buyerOrgId: orgId }, { supplierOrgId: orgId }] },
    include: { obligations: true, escrow: true },
  });
  let exposureMinor = "0";
  for (const a of agreements) {
    const isBuyer = a.buyerOrgId === orgId;
    for (const o of a.obligations) {
      if (["PENDING", "BLOCKED", "READY", "IN_PROGRESS", "EVIDENCE_SUBMITTED", "IN_REVIEW", "VERIFIED", "AUTHORIZED", "DISPUTED", "ON_HOLD"].includes(o.status)) {
        if (isBuyer) exposureMinor = addMinor(exposureMinor, o.allocationMinor);
      }
    }
  }

  // Projection floors at zero — a shortfall is possible (pending outflows can
  // exceed observed balance); it is surfaced as a shortfall note, not a crash.
  const shortfall = cmpMinor(pendingOutflowMinor, onChainTotal) > 0;
  const projected = shortfall ? "0" : subMinor(onChainTotal, pendingOutflowMinor);

  return {
    balances,
    projectionMinor: projected,
    projectionDisplay: `${formatMinor(projected, "XLM")} XLM${shortfall ? " (shortfall: pending outflows exceed observed balance)" : ""}`,
    exposureMinor,
    exposureDisplay: `${formatMinor(exposureMinor, "XLM")} XLM`,
    disclosure:
      "On-chain balances are observed live from Stellar Horizon. Internal projections subtract instructions created but not yet submitted. Exposure counts outstanding milestone allocations on funded agreements where this organization is the buyer — it is an internal accounting figure, not an on-chain fact.",
  };
}

export const ScheduledPaymentSchema = z.object({
  label: z.string().min(1).max(200),
  amountMinor: z.string().regex(/^\d+$/),
  dueAt: z.string().datetime(),
  agreementId: z.string().default(""),
});

export async function schedulePayment(input: z.infer<typeof ScheduledPaymentSchema>, actor: Actor, ip?: string) {
  const payment = await prisma.scheduledPayment.create({
    data: {
      orgId: actor.orgId,
      label: input.label,
      amountMinor: input.amountMinor,
      dueAt: new Date(input.dueAt),
      agreementId: input.agreementId,
    },
  });
  await audit({
    orgId: actor.orgId, actor, action: "treasury.payment_scheduled",
    resourceType: "scheduled_payment", resourceId: payment.id,
    after: { label: input.label, amountMinor: input.amountMinor, dueAt: input.dueAt },
    ip,
  });
  return payment;
}

export async function cashForecast(orgId: string, horizonDays = 30): Promise<{
  points: { day: string; inflowMinor: string; outflowMinor: string; netMinor: string }[];
  methodology: string;
}> {
  const scheduled = await prisma.scheduledPayment.findMany({ where: { orgId, status: "SCHEDULED" }, take: 500 });
  const agreements = await prisma.agreement.findMany({
    where: { OR: [{ orgId }, { buyerOrgId: orgId }, { supplierOrgId: orgId }], status: { in: ["ACTIVE", "FUNDED", "SETTLING"] } },
    include: { obligations: true },
  });
  const now = new Date();
  const points: { day: string; inflowMinor: string; outflowMinor: string; netMinor: string }[] = [];
  let balanceMinor = "0";
  for (let i = 0; i < horizonDays; i++) {
    const day = new Date(now.getTime() + i * 24 * 3600 * 1000);
    const key = day.toISOString().slice(0, 10);
    let inflow = 0n;
    let outflow = 0n;
    for (const s of scheduled) {
      if (s.dueAt.toISOString().slice(0, 10) === key) {
        inflow += BigInt(s.amountMinor); // scheduled receipts, conservative assumption
      }
    }
    for (const a of agreements) {
      for (const o of a.obligations) {
        if (o.dueAt && o.dueAt.toISOString().slice(0, 10) === key && o.status !== "RELEASED") {
          if (a.buyerOrgId === orgId) outflow += BigInt(o.allocationMinor);
          if (a.supplierOrgId === orgId) inflow += BigInt(o.allocationMinor);
        }
      }
    }
    balanceMinor += inflow - outflow;
    points.push({ day: key, inflowMinor: inflow.toString(), outflowMinor: outflow.toString(), netMinor: balanceMinor.toString() });
  }
  return {
    points,
    methodology:
      "Deterministic projection over " + horizonDays + " days: inflows from scheduled receipts and obligations due where this organization is the supplier; outflows from obligations due where it is the buyer. Excludes new agreements and assumes obligations settle on their due date.",
  };
}

export async function reconciliationSummary(orgId: string) {
  const entries = await prisma.reconciliationEntry.findMany({
    where: { orgId },
    orderBy: { observedAt: "desc" },
    take: 100,
  });
  const matched = entries.filter((e) => e.status === "MATCHED").length;
  const unmatched = entries.filter((e) => e.status === "UNMATCHED").length;
  const missing = entries.filter((e) => e.status === "MISSING_ONCHAIN").length;
  return { entries, matched, unmatched, missing, healthy: unmatched === 0 && missing === 0 };
}

export function assertTreasuryReadAccess(orgId: string, actor: Actor): void {
  if (actor.orgId !== orgId) throw new AppError("TENANT_ISOLATION", "Treasury data belongs to another workspace");
}

export { cmpMinor };
