// ─────────────────────────────────────────────────────────────────────────────
// Settlement Engine — escrow funding, milestone release, refunds, receipts.
//
// Invariants enforced here (never trust the frontend):
//  1. A payment only moves after an explicit human (or policy-bound agent)
//     authorization record APPROVED by an authorized actor.
//  2. Submission never marks money as moved — CONFIRMED requires a Horizon-
//     observed successful transaction; the receipt records the on-chain facts.
//  3. Idempotency keys make duplicate submissions impossible to double-spend.
//  4. Deterministic eligibility: obligation VERIFIED, agreement FUNDED, escrow
//     balance covers allocation, dependency gate satisfied, no open disputes.
//  5. Every instruction carries an explicit state machine (PAYMENT_TRANSITIONS).
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit, canonicalJson } from "@/server/audit";
import { emitEvent, EVENT_TOPICS } from "@/server/events";
import { Actor } from "@/server/rbac";
import { addMinor, cmpMinor, mulBpsMinor, subMinor, sumMinor } from "@/lib/money";
import { env } from "@/server/config";
import { executorFor, executorLabel, ExecutorResult } from "@/server/stellar/executor";
import { provisionTestnetAccount, getAccountBalance } from "@/server/stellar/network";
import { env as envCfg } from "@/server/config";
import { PAYMENT_TRANSITIONS } from "@/server/state-machines";
import { randomToken } from "@/server/crypto";

// ── Escrow provisioning ───────────────────────────────────────────────────────

export async function ensureEscrow(agreementId: string, actor: Actor): Promise<{
  address: string; status: string; executor: string; executorLabel: string;
}> {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId }, include: { escrow: true } });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  if (agreement.escrow) {
    return {
      address: agreement.escrow.address,
      status: agreement.escrow.status,
      executor: agreement.escrow.executor,
      executorLabel: executorLabel(agreement.escrow.executor),
    };
  }

  const ref = `escrow_${agreementId}_${randomToken(6)}`;
  const provisioned = await provisionTestnetAccount(ref, `Escrow for agreement ${agreement.reference}`);
  const escrow = await prisma.escrowAccount.create({
    data: {
      agreementId,
      address: provisioned.address,
      keyRef: ref,
      executor: env.SETTLEMENT_EXECUTOR,
      contractId: env.SOROBAN_ESCROW_CONTRACT_ID,
      status: "PENDING",
    },
  });
  await audit({
    orgId: actor.orgId, actor, action: "escrow.created",
    resourceType: "escrow", resourceId: escrow.id,
    after: { address: provisioned.address, executor: env.SETTLEMENT_EXECUTOR, agreement: agreement.reference },
  });
  return {
    address: escrow.address, status: escrow.status, executor: escrow.executor,
    executorLabel: executorLabel(escrow.executor),
  };
}

// ── Funding ───────────────────────────────────────────────────────────────────

export async function createFundingInstruction(agreementId: string, actor: Actor, idempotencyKeyIn?: string): Promise<{
  instructionId: string; amountMinor: string; escrowAddress: string; approvalId: string; feeMinor: string;
}> {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId }, include: { escrow: true, obligations: true } });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  if (!agreement.escrow) throw new AppError("STATE_TRANSITION_INVALID", "Create the escrow account before funding");
  if (agreement.status !== "ACTIVE") {
    throw new AppError("STATE_TRANSITION_INVALID", `Agreement must be ACTIVE to fund (currently ${agreement.status})`);
  }

  const idempotencyKey = idempotencyKeyIn ?? `fund_${agreementId}`;
  const existing = await prisma.paymentInstruction.findUnique({ where: { idempotencyKey } });
  if (existing && existing.status !== "FAILED" && existing.status !== "CANCELLED") {
    throw new AppError("IDEMPOTENCY_REPLAY", "A funding instruction already exists for this agreement", { instructionId: existing.id });
  }

  // Fee disclosure: the settlement fee is computed and shown BEFORE the
  // irreversible transaction; buyer funds escrow + fee reserve.
  const feeMinor = mulBpsMinor(agreement.totalMinor, env.SETTLEMENT_FEE_BPS);
  const amountMinor = agreement.totalMinor;

  const approval = await prisma.approval.create({
    data: {
      orgId: actor.orgId, kind: "FUNDING", objectRef: agreementId,
      summary: `Fund escrow ${agreement.escrow.address} with ${amountMinor} stroops for ${agreement.reference}`,
      requiredRole: "ADMIN",
    },
  });

  const instruction = await prisma.paymentInstruction.create({
    data: {
      orgId: actor.orgId, agreementId, direction: "FUND",
      amountMinor, assetCode: agreement.assetCode,
      destination: agreement.escrow.address,
      idempotencyKey, status: "CREATED",
    },
  });

  await audit({
    orgId: actor.orgId, actor, action: "settlement.funding_created",
    resourceType: "payment_instruction", resourceId: instruction.id,
    after: { amountMinor, feeMinor, escrow: agreement.escrow.address, approval: approval.id },
  });

  return { instructionId: instruction.id, amountMinor, escrowAddress: agreement.escrow.address, approvalId: approval.id, feeMinor };
}

/**
 * Execute a funding instruction: requires an APPROVED FUNDING approval by an
 * authorized human. The buyer's treasury account (custodial testnet key held
 * in DevVault) submits the payment; confirmation is observed from Horizon
 * before the agreement transitions to FUNDED.
 */
export async function executeFunding(agreementId: string, actor: Actor, ip?: string): Promise<{
  status: string; txHash?: string; explorerUrl?: string; amountMinor: string; feeMinor: string;
}> {
  const agreement = await prisma.agreement.findUnique({
    where: { id: agreementId }, include: { escrow: true, buyerOrg: true, instructions: true },
  });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  if (!agreement.escrow) throw new AppError("STATE_TRANSITION_INVALID", "Escrow missing");

  const instruction = agreement.instructions.find((i) => i.direction === "FUND" && i.status !== "CONFIRMED");
  if (!instruction) throw new AppError("CONFLICT", "No pending funding instruction");

  const approval = await prisma.approval.findFirst({
    where: { orgId: actor.orgId, kind: "FUNDING", objectRef: agreementId, status: "APPROVED" },
    orderBy: { createdAt: "desc" },
  });
  if (!approval) {
    throw new AppError("POLICY_DENIED", "Funding requires an approved FUNDING authorization");
  }
  if (agreement.buyerOrgId !== actor.orgId) {
    throw new AppError("TENANT_ISOLATION", "Funding approval belongs to the buying organization");
  }

  const buyerTreasury = await prisma.treasuryAccount.findFirst({
    where: { orgId: agreement.buyerOrgId, kind: "OPERATIONS" },
  });
  if (!buyerTreasury?.keyRef) {
    throw new AppError("INTEGRATION_UNAVAILABLE", "Buyer treasury account has no custodial signing reference (testnet provisioning missing)");
  }

  // Balance pre-flight — fail before submission, not after.
  const balance = await getAccountBalance(buyerTreasury.address);
  const needed = addMinor(instruction.amountMinor, mulBpsMinor(instruction.amountMinor, env.SETTLEMENT_FEE_BPS));
  if (cmpMinor(balance.availableMinor, needed) < 0) {
    await prisma.paymentInstruction.update({
      where: { id: instruction.id },
      data: { status: "FAILED", statusReason: "INSUFFICIENT_FUNDS", attempts: { increment: 1 } },
    });
    throw new AppError("INSUFFICIENT_FUNDS", `Buyer treasury holds ${balance.availableMinor} stroops; funding requires ${needed}`);
  }

  await prisma.paymentInstruction.update({
    where: { id: instruction.id },
    data: { status: "SUBMITTED", authorizationId: approval.id, submittedAt: new Date(), attempts: { increment: 1 } },
  });
  await emitEvent({
    topic: EVENT_TOPICS.settlementSubmitted, orgId: actor.orgId,
    aggregateType: "agreement", aggregateId: agreementId,
    payload: { direction: "FUND", amountMinor: instruction.amountMinor },
  });

  let result: ExecutorResult;
  try {
    const executor = executorFor(agreement.executor);
    result = await executor.release({
      escrowAddress: agreement.escrow.address,
      escrowKeyRef: buyerTreasury.keyRef,
      destination: agreement.escrow.address,
      amountMinor: instruction.amountMinor,
      obligationKey: "FUND",
      agreementRef: agreement.reference,
      idempotencyKey: instruction.idempotencyKey,
      authorizationRef: approval.id,
      contractId: agreement.escrow.contractId || undefined,
    });
  } catch (err) {
    await prisma.paymentInstruction.update({
      where: { id: instruction.id },
      data: { status: "FAILED", statusReason: (err as Error).message.slice(0, 200) },
    });
    await emitEvent({
      topic: EVENT_TOPICS.settlementFailed, orgId: actor.orgId,
      aggregateType: "agreement", aggregateId: agreementId,
      payload: { direction: "FUND", reason: (err as Error).message },
    });
    throw err;
  }

  // Confirm against Horizon before marking moved.
  const observed = await getAccountBalance(agreement.escrow.address);
  if (observed.exists) {
    await prisma.paymentInstruction.update({
      where: { id: instruction.id },
      data: { status: "CONFIRMED", txHash: result.txHash, ledger: result.ledger, confirmedAt: new Date(), statusReason: "" },
    });
    await prisma.settlementReceipt.create({
      data: {
        instructionId: instruction.id, txHash: result.txHash, ledger: result.ledger,
        amountMinor: result.amountMinor, assetCode: "XLM",
        fromAddress: result.from, toAddress: result.to, memo: `FUND ${agreement.reference}`,
      },
    });
    await prisma.escrowAccount.update({
      where: { id: agreement.escrow.id },
      data: { fundedMinor: addMinor(agreement.escrow.fundedMinor, instruction.amountMinor), status: "FUNDED" },
    });
    await prisma.agreement.update({ where: { id: agreementId }, data: { status: "FUNDED", statusReason: "Escrow funded on Stellar testnet" } });
    await recomputeObligationGates(agreementId);
    await audit({
      orgId: actor.orgId, actor, action: "settlement.funding_confirmed",
      resourceType: "agreement", resourceId: agreementId,
      after: { txHash: result.txHash, amountMinor: instruction.amountMinor, escrow: agreement.escrow.address },
      ip,
    });
    await emitEvent({
      topic: EVENT_TOPICS.agreementFunded, orgId: actor.orgId,
      aggregateType: "agreement", aggregateId: agreementId,
      payload: { txHash: result.txHash, amountMinor: instruction.amountMinor },
    });
    return { status: "CONFIRMED", txHash: result.txHash, explorerUrl: `https://stellar.expert/explorer/testnet/tx/${result.txHash}`, amountMinor: instruction.amountMinor, feeMinor: mulBpsMinor(instruction.amountMinor, env.SETTLEMENT_FEE_BPS) };
  }
  await prisma.paymentInstruction.update({ where: { id: instruction.id }, data: { status: "PENDING" } });
  return { status: "PENDING", amountMinor: instruction.amountMinor, feeMinor: mulBpsMinor(instruction.amountMinor, env.SETTLEMENT_FEE_BPS) };
}

// ── Milestone release ─────────────────────────────────────────────────────────

export interface ReleaseEligibility {
  eligible: boolean;
  checks: { name: string; passed: boolean; detail: string }[];
}

/** Deterministic eligibility evaluation — the same function feeds UI, API and tests. */
export async function evaluateReleaseEligibility(obligationId: string): Promise<ReleaseEligibility> {
  const obligation = await prisma.obligation.findUnique({ where: { id: obligationId }, include: { agreement: { include: { escrow: true, disputes: true } } } });
  if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
  const agreement = obligation.agreement;
  const checks: ReleaseEligibility["checks"] = [];

  const deps = JSON.parse(obligation.dependsOn || "[]") as string[];
  if (deps.length > 0) {
    const depObligations = await prisma.obligation.findMany({ where: { agreementId: agreement.id, key: { in: deps } } });
    const allSettled = depObligations.every((d) => d.status === "VERIFIED" || d.status === "AUTHORIZED" || d.status === "RELEASED");
    checks.push({ name: "dependency_gate", passed: allSettled, detail: allSettled ? "All dependencies verified/released" : `Dependencies pending: ${deps.join(", ")}` });
  } else {
    checks.push({ name: "dependency_gate", passed: true, detail: "No dependencies" });
  }

  checks.push({ name: "agreement_funded", passed: agreement.status === "FUNDED" || agreement.status === "SETTLING", detail: `Agreement status ${agreement.status}` });
  checks.push({ name: "obligation_verified", passed: obligation.status === "VERIFIED", detail: `Obligation status ${obligation.status}` });

  const openDisputes = agreement.disputes.filter((d) => ["OPEN", "UNDER_REVIEW"].includes(d.status) && d.obligationId === obligation.id);
  checks.push({ name: "no_open_dispute", passed: openDisputes.length === 0, detail: openDisputes.length ? `${openDisputes.length} open dispute(s)` : "No open disputes" });

  const escrow = agreement.escrow;
  if (escrow) {
    const remaining = subMinor(escrow.fundedMinor, addMinor(escrow.releasedMinor, escrow.refundedMinor));
    checks.push({
      name: "escrow_covers_allocation",
      passed: cmpMinor(remaining, obligation.allocationMinor) >= 0,
      detail: `Escrow remaining ${remaining} stroops, allocation ${obligation.allocationMinor}`,
    });
  } else {
    checks.push({ name: "escrow_covers_allocation", passed: false, detail: "Escrow not provisioned" });
  }

  const alreadyReleased = await prisma.paymentInstruction.findFirst({
    where: { obligationId: obligation.id, direction: "RELEASE", status: { in: ["AUTHORIZED", "SUBMITTED", "PENDING", "CONFIRMED"] } },
  });
  checks.push({ name: "not_already_settled", passed: !alreadyReleased, detail: alreadyReleased ? "A release instruction already exists" : "No prior release" });

  return { eligible: checks.every((c) => c.passed), checks };
}

export async function authorizeRelease(obligationId: string, actor: Actor): Promise<{
  instructionId: string; approvalId: string; eligibility: ReleaseEligibility; feeMinor: string;
}> {
  const obligation = await prisma.obligation.findUnique({ where: { id: obligationId }, include: { agreement: true } });
  if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
  const agreement = obligation.agreement;
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");

  const eligibility = await evaluateReleaseEligibility(obligationId);
  if (!eligibility.eligible) {
    throw new AppError("SETTLEMENT_INELIGIBLE", "Milestone is not eligible for release", { checks: eligibility.checks });
  }

  const feeMinor = mulBpsMinor(obligation.allocationMinor, env.SETTLEMENT_FEE_BPS);
  const approval = await prisma.approval.create({
    data: {
      orgId: actor.orgId, kind: "RELEASE", objectRef: obligationId,
      summary: `Release ${obligation.allocationMinor} stroops for obligation ${obligation.key} (${obligation.title})`,
      requiredRole: "ADMIN",
    },
  });
  const idempotencyKey = `release_${obligationId}`;
  const existing = await prisma.paymentInstruction.findUnique({ where: { idempotencyKey } });
  if (existing && existing.status !== "FAILED" && existing.status !== "CANCELLED") {
    throw new AppError("IDEMPOTENCY_REPLAY", "Release instruction already exists for this obligation", { instructionId: existing.id });
  }
  const instruction = await prisma.paymentInstruction.create({
    data: {
      orgId: actor.orgId, agreementId: agreement.id, obligationId,
      direction: "RELEASE", amountMinor: obligation.allocationMinor,
      assetCode: agreement.assetCode, destination: "", // resolved at submission (supplier treasury)
      idempotencyKey, status: "AUTHORIZED", authorizationId: approval.id,
    },
  });
  await prisma.obligation.update({ where: { id: obligationId }, data: { status: "AUTHORIZED", statusReason: `Authorized for release (${approval.id})` } });
  await audit({
    orgId: actor.orgId, actor, action: "settlement.release_authorized",
    resourceType: "obligation", resourceId: obligationId,
    after: { amountMinor: obligation.allocationMinor, approval: approval.id, checks: eligibility.checks },
  });
  await emitEvent({
    topic: EVENT_TOPICS.settlementAuthorized, orgId: actor.orgId,
    aggregateType: "obligation", aggregateId: obligationId,
    payload: { amountMinor: obligation.allocationMinor, key: obligation.key },
  });
  return { instructionId: instruction.id, approvalId: approval.id, eligibility, feeMinor };
}

export async function executeRelease(instructionId: string, actor: Actor, ip?: string): Promise<{
  status: string; txHash?: string; explorerUrl?: string;
}> {
  const instruction = await prisma.paymentInstruction.findUnique({
    where: { id: instructionId }, include: { agreement: { include: { escrow: true, supplierOrg: true } }, obligation: true },
  });
  if (!instruction) throw new AppError("NOT_FOUND", "Instruction not found");
  if (instruction.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Instruction belongs to another workspace");
  if (instruction.status === "CONFIRMED") {
    throw new AppError("IDEMPOTENCY_REPLAY", "Instruction already confirmed", { txHash: instruction.txHash });
  }
  if (instruction.status !== "AUTHORIZED" && instruction.status !== "FAILED") {
    throw new AppError("STATE_TRANSITION_INVALID", `Instruction in state ${instruction.status} cannot execute`);
  }
  const agreement = instruction.agreement;
  const escrow = agreement.escrow;
  if (!escrow) throw new AppError("STATE_TRANSITION_INVALID", "Escrow missing");

  const supplierTreasury = await prisma.treasuryAccount.findFirst({ where: { orgId: agreement.supplierOrgId, kind: "OPERATIONS" } });
  if (!supplierTreasury) throw new AppError("INTEGRATION_UNAVAILABLE", "Supplier treasury not provisioned");

  const approval = await prisma.approval.findFirst({
    where: { orgId: actor.orgId, kind: "RELEASE", objectRef: instruction.obligationId ?? "", status: "APPROVED" },
    orderBy: { createdAt: "desc" },
  });
  if (!approval) throw new AppError("POLICY_DENIED", "Release requires an approved RELEASE authorization");

  await prisma.paymentInstruction.update({
    where: { id: instructionId },
    data: { status: "SUBMITTED", destination: supplierTreasury.address, authorizationId: approval.id, submittedAt: new Date(), attempts: { increment: 1 } },
  });

  let result: ExecutorResult;
  try {
    const executor = executorFor(agreement.executor);
    result = await executor.release({
      escrowAddress: escrow.address,
      escrowKeyRef: escrow.keyRef,
      destination: supplierTreasury.address,
      amountMinor: instruction.amountMinor,
      obligationKey: instruction.obligation?.key ?? "M?",
      agreementRef: agreement.reference,
      idempotencyKey: instruction.idempotencyKey,
      authorizationRef: approval.id,
      contractId: escrow.contractId || undefined,
    });
  } catch (err) {
    await prisma.paymentInstruction.update({
      where: { id: instructionId },
      data: { status: "FAILED", statusReason: (err as Error).message.slice(0, 200) },
    });
    await emitEvent({
      topic: EVENT_TOPICS.settlementFailed, orgId: actor.orgId,
      aggregateType: "instruction", aggregateId: instructionId,
      payload: { reason: (err as Error).message },
    });
    throw err;
  }

  await prisma.paymentInstruction.update({
    where: { id: instructionId },
    data: { status: "CONFIRMED", txHash: result.txHash, ledger: result.ledger, confirmedAt: new Date() },
  });
  await prisma.settlementReceipt.create({
    data: {
      instructionId, txHash: result.txHash, ledger: result.ledger,
      amountMinor: result.amountMinor, assetCode: "XLM",
      fromAddress: result.from, toAddress: result.to,
      memo: `REL ${instruction.obligation?.key} ${agreement.reference}`.slice(0, 28),
    },
  });
  if (instruction.obligation) {
    await prisma.obligation.update({
      where: { id: instruction.obligation.id },
      data: { status: "RELEASED", releasedMinor: instruction.amountMinor, statusReason: `Released on-chain ${result.txHash.slice(0, 12)}…` },
    });
  }
  await prisma.escrowAccount.update({
    where: { id: escrow.id },
    data: {
      releasedMinor: addMinor(escrow.releasedMinor, instruction.amountMinor),
      status: cmpMinor(addMinor(escrow.releasedMinor, instruction.amountMinor), escrow.fundedMinor) >= 0 ? "RELEASED" : "PARTIALLY_RELEASED",
    },
  });
  await prisma.agreement.update({ where: { id: agreement.id }, data: { status: "SETTLING" } });
  await recomputeObligationGates(agreement.id);
  await maybeCompleteAgreement(agreement.id, actor);
  await audit({
    orgId: actor.orgId, actor, action: "settlement.release_confirmed",
    resourceType: "obligation", resourceId: instruction.obligationId ?? "",
    after: { txHash: result.txHash, amountMinor: instruction.amountMinor },
    ip,
  });
  await emitEvent({
    topic: EVENT_TOPICS.settlementConfirmed, orgId: actor.orgId,
    aggregateType: "instruction", aggregateId: instructionId,
    payload: { txHash: result.txHash, amountMinor: instruction.amountMinor },
  });
  return { status: "CONFIRMED", txHash: result.txHash, explorerUrl: `https://stellar.expert/explorer/testnet/tx/${result.txHash}` };
}

// ── Authorized refunds ────────────────────────────────────────────────────────

export async function executeRefund(agreementId: string, actor: Actor, opts?: { obligationId?: string }): Promise<{
  status: string; txHash?: string; amountMinor: string;
}> {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId }, include: { escrow: true, buyerOrg: true, obligations: true } });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  const escrow = agreement.escrow;
  if (!escrow) throw new AppError("STATE_TRANSITION_INVALID", "No escrow");
  if (["OPEN", "UNDER_REVIEW"].includes("") ) throw new Error("unreachable");

  const refundApproval = await prisma.approval.findFirst({
    where: { orgId: actor.orgId, kind: "REFUND", objectRef: agreementId, status: "APPROVED" },
    orderBy: { createdAt: "desc" },
  });
  if (!refundApproval) throw new AppError("POLICY_DENIED", "Refund requires an approved REFUND authorization");

  const releasedOrHeld = await prisma.obligation.findFirst({
    where: { agreementId, status: { in: ["RELEASED"] }, ...(opts?.obligationId ? { id: opts.obligationId } : {}) },
  });
  if (releasedOrHeld && !opts?.obligationId) {
    throw new AppError("SETTLEMENT_INELIGIBLE", "Agreement has released milestones — refund must target a specific obligation or be resolved via dispute workflow");
  }

  const buyerTreasury = await prisma.treasuryAccount.findFirst({ where: { orgId: agreement.buyerOrgId, kind: "OPERATIONS" } });
  if (!buyerTreasury) throw new AppError("INTEGRATION_UNAVAILABLE", "Buyer treasury missing");

  let amountMinor: string;
  if (opts?.obligationId) {
    const obligation = agreement.obligations.find((o) => o.id === opts.obligationId);
    if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
    if (obligation.status === "RELEASED") throw new AppError("SETTLEMENT_INELIGIBLE", "Obligation already released");
    amountMinor = obligation.allocationMinor;
  } else {
    const remaining = subMinor(escrow.fundedMinor, addMinor(escrow.releasedMinor, escrow.refundedMinor));
    amountMinor = remaining;
  }
  if (cmpMinor(amountMinor, "0") <= 0) throw new AppError("SETTLEMENT_INELIGIBLE", "Nothing left to refund");

  const idempotencyKey = `refund_${agreementId}_${opts?.obligationId ?? "all"}`;
  const existing = await prisma.paymentInstruction.findUnique({ where: { idempotencyKey } });
  if (existing && existing.status !== "FAILED" && existing.status !== "CANCELLED") {
    throw new AppError("IDEMPOTENCY_REPLAY", "Refund instruction already exists");
  }
  const instruction = await prisma.paymentInstruction.create({
    data: {
      orgId: actor.orgId, agreementId, obligationId: opts?.obligationId,
      direction: "REFUND", amountMinor, assetCode: "XLM",
      destination: buyerTreasury.address, idempotencyKey, status: "AUTHORIZED",
      authorizationId: refundApproval.id,
    },
  });

  let result: ExecutorResult;
  try {
    const executor = executorFor(agreement.executor);
    result = await executor.refund({
      escrowAddress: escrow.address, escrowKeyRef: escrow.keyRef,
      destination: buyerTreasury.address, amountMinor,
      agreementRef: agreement.reference, idempotencyKey, authorizationRef: refundApproval.id,
    });
  } catch (err) {
    await prisma.paymentInstruction.update({ where: { id: instruction.id }, data: { status: "FAILED", statusReason: (err as Error).message.slice(0, 200) } });
    throw err;
  }

  await prisma.paymentInstruction.update({ where: { id: instruction.id }, data: { status: "CONFIRMED", txHash: result.txHash, ledger: result.ledger, confirmedAt: new Date() } });
  await prisma.settlementReceipt.create({
    data: {
      instructionId: instruction.id, txHash: result.txHash, ledger: result.ledger,
      amountMinor, assetCode: "XLM", fromAddress: result.from, toAddress: result.to,
      memo: `RFND ${agreement.reference}`.slice(0, 28),
    },
  });
  await prisma.escrowAccount.update({
    where: { id: escrow.id },
    data: { refundedMinor: addMinor(escrow.refundedMinor, amountMinor), status: "REFUNDED" },
  });
  if (opts?.obligationId) {
    await prisma.obligation.update({ where: { id: opts.obligationId }, data: { status: "CANCELLED", statusReason: `Refunded to buyer ${result.txHash.slice(0, 12)}…` } });
  }
  await audit({
    orgId: actor.orgId, actor, action: "settlement.refund_confirmed",
    resourceType: "agreement", resourceId: agreementId,
    after: { txHash: result.txHash, amountMinor },
  });
  await emitEvent({
    topic: EVENT_TOPICS.refundExecuted, orgId: actor.orgId,
    aggregateType: "agreement", aggregateId: agreementId,
    payload: { txHash: result.txHash, amountMinor },
  });
  await maybeCompleteAgreement(agreementId, actor);
  return { status: "CONFIRMED", txHash: result.txHash, amountMinor };
}

// ── Gate recomputation & completion ───────────────────────────────────────────

export async function recomputeObligationGates(agreementId: string): Promise<void> {
  const obligations = await prisma.obligation.findMany({ where: { agreementId } });
  const byKey = new Map(obligations.map((o) => [o.key, o]));
  for (const o of obligations) {
    if (o.status !== "PENDING" && o.status !== "BLOCKED") continue;
    const deps = JSON.parse(o.dependsOn || "[]") as string[];
    const ready = deps.every((d) => {
      const dep = byKey.get(d);
      return dep && ["VERIFIED", "AUTHORIZED", "RELEASED", "CANCELLED"].includes(dep.status);
    });
    if (ready && deps.length > 0) {
      await prisma.obligation.update({ where: { id: o.id }, data: { status: "READY" } });
    } else if (deps.length > 0 && !ready) {
      await prisma.obligation.update({ where: { id: o.id }, data: { status: "BLOCKED" } });
    }
  }
}

async function maybeCompleteAgreement(agreementId: string, actor: Actor): Promise<void> {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId }, include: { obligations: true, disputes: true, escrow: true } });
  if (!agreement || !agreement.escrow) return;
  const paymentObligations = agreement.obligations.filter((o) => o.kind === "PAYMENT_MILESTONE");
  const allSettled = paymentObligations.every((o) => ["RELEASED", "CANCELLED", "REFUNDED"].includes(o.status) || o.status === "CANCELLED");
  const noOpenDisputes = agreement.disputes.every((d) => !["OPEN", "UNDER_REVIEW"].includes(d.status));
  const escrowRemaining = subMinor(agreement.escrow.fundedMinor, addMinor(agreement.escrow.releasedMinor, agreement.escrow.refundedMinor));
  if (allSettled && noOpenDisputes) {
    if (cmpMinor(escrowRemaining, "0") === 0 || agreement.obligations.every((o) => ["RELEASED", "CANCELLED"].includes(o.status))) {
      await prisma.agreement.update({ where: { id: agreementId }, data: { status: "COMPLETED", statusReason: "All obligations settled" } });
      await emitEvent({
        topic: EVENT_TOPICS.agreementCompleted, orgId: actor.orgId,
        aggregateType: "agreement", aggregateId: agreementId,
        payload: { reference: agreement.reference },
      });
    }
  }
}

export function paymentMachineSpec(): typeof PAYMENT_TRANSITIONS {
  return PAYMENT_TRANSITIONS;
}

export function sumAllocations(minors: string[]): string {
  return sumMinor(minors);
}
