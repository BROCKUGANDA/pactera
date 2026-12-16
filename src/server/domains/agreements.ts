// ─────────────────────────────────────────────────────────────────────────────
// Agreement Studio domain — creation, revisions, acceptance, obligation graph.
// The obligation graph is a DAG: dependency cycles are rejected at creation and
// at every amendment. Allocations must sum to the agreement total.
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit, canonicalJson, contentFingerprint } from "@/server/audit";
import { sorobanRail } from "@/server/stellar/executor";
import { env } from "@/server/config";
import { getLatestLedger } from "@/server/stellar/status";
import { emitEvent, EVENT_TOPICS } from "@/server/events";
import type { Actor } from "@/server/rbac";
import { z } from "zod";
import { sumMinor, cmpMinor } from "@/lib/money";
import { AGREEMENT_TRANSITIONS } from "@/server/state-machines";
import { randomToken, sha256Hex } from "@/server/crypto";
import { formatXlmMinor, notifyAgreementParties, notifyOrgAdmins } from "@/server/email/dispatch";

export const EvidenceRequirementSchema = z.object({
  key: z.string().min(1).max(64),
  kind: z.enum(["ATTESTATION", "DOCUMENT", "INSPECTION", "SERIALS", "DECLARATION", "ACCEPTANCE"]),
  title: z.string().min(1).max(200),
  description: z.string().max(2000).default(""),
  required: z.boolean().default(true),
  verifierRole: z.enum(["BUYER", "VERIFIER", "EITHER"]).default("EITHER"),
});
export type EvidenceRequirement = z.infer<typeof EvidenceRequirementSchema>;

export const ObligationInputSchema = z.object({
  key: z.string().regex(/^[A-Z0-9_]{1,16}$/, "Obligation key must be short uppercase id"),
  title: z.string().min(1).max(200),
  description: z.string().max(4000).default(""),
  kind: z.enum(["PAYMENT_MILESTONE", "DELIVERY", "SERVICE", "ACCEPTANCE"]).default("PAYMENT_MILESTONE"),
  allocationMinor: z.string().regex(/^\d+$/),
  dependsOn: z.array(z.string()).default([]),
  evidenceRequirements: z.array(EvidenceRequirementSchema).default([]),
  dueAt: z.string().datetime().nullable().optional(),
  acceptanceWindowDays: z.number().int().min(1).max(90).default(7),
});
export type ObligationInput = z.infer<typeof ObligationInputSchema>;

export const AgreementInputSchema = z.object({
  title: z.string().min(3).max(200),
  description: z.string().max(8000).default(""),
  buyerOrgId: z.string(),
  supplierOrgId: z.string(),
  verifierOrgId: z.string().default(""),
  totalMinor: z.string().regex(/^\d+$/),
  currency: z.string().default("XLM"),
  assetCode: z.string().default("XLM"),
  templateKey: z.string().default(""),
  expiryAt: z.string().datetime().nullable().optional(),
  obligations: z.array(ObligationInputSchema).min(1).max(24),
});
export type AgreementInput = z.infer<typeof AgreementInputSchema>;

/** Reject cycles in the obligation dependency DAG. */
export function assertAcyclic(obligations: { key: string; dependsOn: string[] }[]): void {
  const keys = new Set(obligations.map((o) => o.key));
  const visited = new Map<string, "visiting" | "done">();
  const visit = (key: string, path: string[]): void => {
    const state = visited.get(key);
    if (state === "done") return;
    if (state === "visiting") {
      throw new AppError("VALIDATION_ERROR", `Obligation dependency cycle detected: ${[...path, key].join(" → ")}`);
    }
    visited.set(key, "visiting");
    for (const dep of obligations.find((o) => o.key === key)?.dependsOn ?? []) {
      if (!keys.has(dep)) {
        throw new AppError("VALIDATION_ERROR", `Obligation ${key} depends on unknown obligation ${dep}`);
      }
      visit(dep, [...path, key]);
    }
    visited.set(key, "done");
  };
  for (const o of obligations) visit(o.key, []);
}

export async function createAgreement(input: AgreementInput, actor: Actor, ip?: string): Promise<{ id: string; reference: string }> {
  if (input.buyerOrgId !== actor.orgId) {
    throw new AppError("TENANT_ISOLATION", "Agreements are created by the buying organization");
  }
  const supplier = await prisma.organization.findUnique({ where: { id: input.supplierOrgId } });
  if (!supplier) throw new AppError("NOT_FOUND", "Supplier organization not found");

  const allocationSum = sumMinor(input.obligations.map((o) => o.allocationMinor));
  if (cmpMinor(allocationSum, input.totalMinor) !== 0) {
    throw new AppError(
      "VALIDATION_ERROR",
      `Obligation allocations (${allocationSum}) must sum to agreement total (${input.totalMinor})`
    );
  }
  assertAcyclic(input.obligations);

  const reference = `PT-${new Date().getFullYear()}-${randomToken(3).toUpperCase().replace(/[^A-Z0-9]/g, "X").slice(0, 4)}`;
  const agreement = await prisma.agreement.create({
    data: {
      orgId: actor.orgId,
      reference,
      title: input.title,
      description: input.description,
      buyerOrgId: input.buyerOrgId,
      supplierOrgId: input.supplierOrgId,
      verifierOrgId: input.verifierOrgId || null,
      totalMinor: input.totalMinor,
      currency: input.currency,
      assetCode: input.assetCode,
      templateKey: input.templateKey,
      expiryAt: input.expiryAt ? new Date(input.expiryAt) : null,
      createdById: actor.id,
      status: "DRAFT",
      obligations: {
        create: input.obligations.map((o, idx) => ({
          key: o.key,
          ordinal: idx + 1,
          title: o.title,
          description: o.description,
          kind: o.kind,
          allocationMinor: o.allocationMinor,
          dependsOn: JSON.stringify(o.dependsOn),
          evidenceReq: JSON.stringify(o.evidenceRequirements),
          dueAt: o.dueAt ? new Date(o.dueAt) : null,
          acceptanceWindowDays: o.acceptanceWindowDays,
          status: o.dependsOn.length > 0 ? "PENDING" : "READY",
        })),
      },
      revisions: {
        create: {
          revision: 1,
          snapshot: canonicalJson(input),
          changeNote: "Initial agreement structure",
          createdById: actor.id,
        },
      },
    },
  });

  await audit({
    orgId: actor.orgId, actor, action: "agreement.created",
    resourceType: "agreement", resourceId: agreement.id,
    after: { reference, title: input.title, totalMinor: input.totalMinor, obligations: input.obligations.length },
    ip,
  });
  await emitEvent({
    topic: EVENT_TOPICS.agreementCreated, orgId: actor.orgId,
    aggregateType: "agreement", aggregateId: agreement.id,
    payload: { reference, title: input.title, supplierOrgId: input.supplierOrgId },
  });
  void notifyOrgAdmins(input.supplierOrgId, "agreement.created", {
    reference,
    agreementTitle: input.title,
    agreementId: agreement.id,
    totalAmount: formatXlmMinor(input.totalMinor),
    counterparty: supplier.name,
  });
  return { id: agreement.id, reference };
}

export async function submitForAcceptance(agreementId: string, actor: Actor): Promise<{ status: string }> {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId }, include: { obligations: true } });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  const spec = AGREEMENT_TRANSITIONS.submitForAcceptance;
  if (!spec.from.includes(agreement.status)) {
    throw new AppError("STATE_TRANSITION_INVALID", `Cannot submit from state ${agreement.status}`);
  }
  const obligations = agreement.obligations;
  const sum = sumMinor(obligations.map((o) => o.allocationMinor));
  if (obligations.length === 0 || cmpMinor(sum, agreement.totalMinor) !== 0) {
    throw new AppError("VALIDATION_ERROR", "Obligation allocations must sum to agreement total before submission");
  }
  assertAcyclic(obligations.map((o) => ({ key: o.key, dependsOn: JSON.parse(o.dependsOn || "[]") })));

  await prisma.agreement.update({ where: { id: agreementId }, data: { status: "PENDING_ACCEPTANCE" } });
  await audit({
    orgId: actor.orgId, actor, action: "agreement.submitted_for_acceptance",
    resourceType: "agreement", resourceId: agreementId, after: { from: agreement.status, to: "PENDING_ACCEPTANCE" },
  });
  return { status: "PENDING_ACCEPTANCE" };
}

export async function acceptAgreement(agreementId: string, actor: Actor): Promise<{ status: string }> {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId } });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");

  const isBuyer = agreement.buyerOrgId === actor.orgId;
  const isSupplier = agreement.supplierOrgId === actor.orgId;
  if (!isBuyer && !isSupplier) throw new AppError("TENANT_ISOLATION", "Not a participant of this agreement");

  const updates: Record<string, unknown> = {};
  if (isBuyer && !agreement.acceptedBuyerAt) updates.acceptedBuyerAt = new Date();
  if (isSupplier && !agreement.acceptedSupplierAt) updates.acceptedSupplierAt = new Date();
  if (Object.keys(updates).length === 0) {
    throw new AppError("CONFLICT", "Already accepted by this party");
  }
  const bothAccepted =
    (updates.acceptedBuyerAt || agreement.acceptedBuyerAt) &&
    (updates.acceptedSupplierAt || agreement.acceptedSupplierAt);

  const status = bothAccepted ? "ACTIVE" : agreement.status === "DRAFT" ? "PENDING_ACCEPTANCE" : agreement.status;
  // Soroban rail: dual acceptance registers the agreement + obligation graph
  // on-chain before the DB flips to ACTIVE (failure leaves acceptance retryable).
  // Gate on the configured rail (Agreement.executor is synced at escrow creation,
  // which happens after acceptance in the normal flow).
  if (bothAccepted && (agreement.executor === "soroban" || env.SETTLEMENT_EXECUTOR === "soroban") && !agreement.contractId) {
    await registerAgreementOnChain(agreementId, actor);
  }
  await prisma.agreement.update({ where: { id: agreementId }, data: { ...updates, status } });
  await audit({
    orgId: actor.orgId, actor, action: "agreement.accepted",
    resourceType: "agreement", resourceId: agreementId,
    after: { byOrg: actor.orgId, status },
  });
  await emitEvent({
    topic: EVENT_TOPICS.agreementAccepted, orgId: agreement.orgId,
    aggregateType: "agreement", aggregateId: agreementId,
    payload: { acceptedBy: actor.orgId, status },
  });
  if (bothAccepted) {
    void notifyAgreementParties(agreementId, "all", "agreement.accepted", {
      reference: agreement.reference,
      agreementTitle: agreement.title,
      agreementId,
      totalAmount: formatXlmMinor(agreement.totalMinor),
    });
  }
  return { status };
}

/**
 * Register agreement + obligations on the Soroban suite (soroban rail only).
 * Participants are the orgs' provisioned Stellar addresses (Organization.publicKey).
 */
async function registerAgreementOnChain(agreementId: string, actor: Actor): Promise<void> {
  const agreement = await prisma.agreement.findUnique({
    where: { id: agreementId },
    include: {
      buyerOrg: true, supplierOrg: true, verifierOrg: true,
      obligations: { orderBy: { ordinal: "asc" } },
    },
  });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  const buyer = agreement.buyerOrg.publicKey;
  const supplier = agreement.supplierOrg.publicKey;
  if (!buyer || !supplier) {
    throw new AppError("CONFIGURATION_ERROR", "Participant organizations need provisioned Stellar addresses before Soroban registration");
  }
  const latestRaw = await getLatestLedger().catch(() => null);
  const latest = typeof latestRaw === "number" ? latestRaw : (latestRaw?.sequence ?? 0);
  const configHash = contentFingerprint({
    reference: agreement.reference,
    title: agreement.title,
    totalMinor: agreement.totalMinor,
    currency: agreement.currency,
    buyerOrgId: agreement.buyerOrgId,
    supplierOrgId: agreement.supplierOrgId,
    verifierOrgId: agreement.verifierOrgId,
    obligations: agreement.obligations.map((o) => ({
      key: o.key, title: o.title, allocationMinor: o.allocationMinor,
      dependsOn: JSON.parse(o.dependsOn || "[]") as string[],
      evidenceReq: JSON.parse(o.evidenceReq || "[]"),
    })),
  });
  const contractId = await sorobanRail().registerAgreement({
    buyer,
    supplier,
    verifier: agreement.verifierOrgId ? (agreement.verifierOrg?.publicKey || null) : null,
    configHash,
    expiryLedger: latest + 500_000,
  });
  await sorobanRail().registerObligations(
    contractId,
    agreement.obligations.map((o) => ({
      key: o.key,
      title: o.title,
      allocationMinor: o.allocationMinor,
      dependencies: JSON.parse(o.dependsOn || "[]") as string[],
      evidenceRequirementsHash: sha256Hex(o.evidenceReq || "[]"),
    }))
  );
  await prisma.agreement.update({ where: { id: agreementId }, data: { contractId } });
  await audit({
    orgId: actor.orgId, actor, action: "agreement.registered_onchain",
    resourceType: "agreement", resourceId: agreementId,
    after: { contractId, obligations: agreement.obligations.length },
  });
}

export async function getAgreementForOrg(agreementId: string, orgId: string) {
  const agreement = await prisma.agreement.findUnique({
    where: { id: agreementId },
    include: {
      obligations: { orderBy: { ordinal: "asc" } },
      escrow: true,
      disputes: true,
      instructions: { orderBy: { createdAt: "asc" } },
      buyerOrg: { select: { id: true, name: true, slug: true } },
      supplierOrg: { select: { id: true, name: true, slug: true } },
      verifierOrg: { select: { id: true, name: true, slug: true } },
    },
  });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  const participant = [agreement.orgId, agreement.buyerOrgId, agreement.supplierOrgId, agreement.verifierOrgId ?? ""];
  if (!participant.includes(orgId)) {
    throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  }
  return agreement;
}

export async function listAgreementsForOrg(orgId: string, opts?: { status?: string }) {
  return prisma.agreement.findMany({
    where: {
      OR: [{ orgId }, { buyerOrgId: orgId }, { supplierOrgId: orgId }, { verifierOrgId: orgId }],
      ...(opts?.status ? { status: opts.status } : {}),
    },
    include: { obligations: true, escrow: true, buyerOrg: { select: { name: true } }, supplierOrg: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

export async function amendAgreement(agreementId: string, input: AgreementInput, actor: Actor, changeNote: string): Promise<{ revision: number }> {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId }, include: { escrow: true } });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  if (["COMPLETED", "CANCELLED", "EXPIRED"].includes(agreement.status)) {
    throw new AppError("STATE_TRANSITION_INVALID", `Cannot amend an agreement in state ${agreement.status}`);
  }
  if (agreement.escrow && agreement.escrow.fundedMinor !== "0") {
    throw new AppError("STATE_TRANSITION_INVALID", "Funded agreements require dispute or cancellation workflows, not structural amendment");
  }
  const allocationSum = sumMinor(input.obligations.map((o) => o.allocationMinor));
  if (cmpMinor(allocationSum, input.totalMinor) !== 0) {
    throw new AppError("VALIDATION_ERROR", "Obligation allocations must sum to agreement total");
  }
  assertAcyclic(input.obligations);
  const revision = agreement.revision + 1;

  await prisma.$transaction([
    prisma.obligation.deleteMany({ where: { agreementId } }),
    prisma.obligation.createMany({
      data: input.obligations.map((o, idx) => ({
        agreementId,
        key: o.key,
        ordinal: idx + 1,
        title: o.title,
        description: o.description,
        kind: o.kind,
        allocationMinor: o.allocationMinor,
        dependsOn: JSON.stringify(o.dependsOn),
        evidenceReq: JSON.stringify(o.evidenceRequirements),
        dueAt: o.dueAt ? new Date(o.dueAt) : null,
        acceptanceWindowDays: o.acceptanceWindowDays,
        status: o.dependsOn.length > 0 ? "PENDING" : "READY",
      })),
    }),
    prisma.agreementRevision.create({
      data: { agreementId, revision, snapshot: canonicalJson(input), changeNote, createdById: actor.id },
    }),
    prisma.agreement.update({
      where: { id: agreementId },
      data: {
        revision, title: input.title, description: input.description,
        totalMinor: input.totalMinor, status: "PENDING_ACCEPTANCE",
        acceptedBuyerAt: null, acceptedSupplierAt: null,
      },
    }),
  ]);
  await audit({
    orgId: actor.orgId, actor, action: "agreement.amended",
    resourceType: "agreement", resourceId: agreementId,
    after: { revision, changeNote },
  });
  return { revision };
}

export async function agreementActivity(agreementId: string, orgId: string) {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId }, select: { orgId: true, buyerOrgId: true, supplierOrgId: true, verifierOrgId: true } });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (![agreement.orgId, agreement.buyerOrgId, agreement.supplierOrgId, agreement.verifierOrgId ?? ""].includes(orgId)) {
    throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  }
  // Scope strictly to this agreement's aggregate family (agreement + its
  // obligations/instructions) — never other tenants' events.
  const [childObligations, childInstructions] = await Promise.all([
    prisma.obligation.findMany({ where: { agreementId }, select: { id: true } }),
    prisma.paymentInstruction.findMany({ where: { agreementId }, select: { id: true } }),
  ]);
  const aggregateIds = [agreementId, ...childObligations.map((o) => o.id), ...childInstructions.map((i) => i.id)];
  const rows = await prisma.domainEvent.findMany({
    where: { aggregateId: { in: aggregateIds } },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  // Payloads are stored as canonical JSON strings — parse for consumers.
  const events = rows.map((e) => ({ ...e, payload: safeParse(e.payload) }));
  const auditRows = await prisma.auditLog.findMany({
    where: { resourceId: agreementId },
    orderBy: { seq: "desc" },
    take: 100,
  });
  return { events, auditRows };
}

function safeParse(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export const AGREEMENT_TEMPLATES = [
  {
    key: "solar-equipment-3-milestone",
    name: "Solar equipment procurement — 3 milestones",
    description: "Dispatch 30% · Delivery acceptance 50% · Installation verification 20%",
    obligations: [
      { key: "M1_DISPATCH", title: "Verified dispatch from supplier facility", allocationShare: 0.3, dependsOn: [], evidence: ["ATTESTATION", "SERIALS"] },
      { key: "M2_DELIVERY", title: "Delivery accepted at site", allocationShare: 0.5, dependsOn: ["M1_DISPATCH"], evidence: ["ATTESTATION", "ACCEPTANCE"] },
      { key: "M3_INSTALL", title: "Installation verified", allocationShare: 0.2, dependsOn: ["M2_DELIVERY"], evidence: ["INSPECTION", "DECLARATION"] },
    ],
  },
  {
    key: "services-2-milestone",
    name: "Professional services — 2 milestones",
    description: "Kickoff completion 40% · Final acceptance 60%",
    obligations: [
      { key: "M1_KICKOFF", title: "Kickoff deliverables accepted", allocationShare: 0.4, dependsOn: [], evidence: ["DOCUMENT"] },
      { key: "M2_FINAL", title: "Final acceptance", allocationShare: 0.6, dependsOn: ["M1_KICKOFF"], evidence: ["DOCUMENT", "ACCEPTANCE"] },
    ],
  },
] as const;
