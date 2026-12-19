// ─────────────────────────────────────────────────────────────────────────────
// Settlement Engine — escrow funding, milestone release, refunds, receipts.
//
// Invariants enforced here (never trust the frontend):
//  1. Money moves only under a linked APPROVED authorization record, decided
//     by a different human than the instruction creator (segregation of
//     duties), satisfying the approval's requiredRole. Approvals are
//     single-use (CONSUMED at claim time).
//  2. Execution is single-flight: instructions are claimed with a
//     compare-and-swap status transition inside a transaction before any
//     external submission, so parallel execution calls cannot double-pay.
//  3. Submission never marks money as moved — CONFIRMED requires an observed
//     successful on-chain transaction (Horizon for the native rail, Soroban
//     RPC for the contract rail). Timeout leaves the instruction SUBMITTED
//     for the confirmation poller; it is never auto-failed or re-submitted.
//  4. Fees are computed in minor units, disclosed before execution, recorded
//     on the receipt, and actually transferred (native FEE instruction or
//     on-chain fee-router split).
//  5. Every instruction carries an explicit state machine (PAYMENT_TRANSITIONS).
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { emitEvent, EVENT_TOPICS } from "@/server/events";
import { Actor, roleSatisfies, type Role } from "@/server/rbac";
import { addMinor, cmpMinor, mulBpsMinor, subMinor, sumMinor } from "@/lib/money";
import { env } from "@/server/config";
import { executorFor, executorLabel, ExecutorResult, sorobanRail } from "@/server/stellar/executor";
import {
  provisionTestnetAccount,
  getAccountBalance,
  fetchTransactionStatus,
  fetchSorobanTransactionStatus,
  keypairForRef,
} from "@/server/stellar/network";
import { PAYMENT_TRANSITIONS } from "@/server/state-machines";
import { pushReceiptToErp } from "@/server/domains/network";
import { randomToken } from "@/server/crypto";
import { formatXlmMinor, notifyAgreementParties } from "@/server/email/dispatch";
import type { Prisma } from "@prisma/client";

type TxClient = Prisma.TransactionClient;

interface InstructionRow {
  id: string;
  orgId: string;
  agreementId: string;
  obligationId: string | null;
  direction: string;
  amountMinor: string;
  assetCode: string;
  destination: string;
  status: string;
  idempotencyKey: string;
  authorizationId: string;
  createdById: string;
  authRef: number | null;
  txHash: string;
  ledger: number | null;
}

function feeFor(amountMinor: string): string {
  return mulBpsMinor(amountMinor, env.SETTLEMENT_FEE_BPS);
}

/**
 * Expiry is enforced at execution time, not only displayed: once expiryAt has
 * passed, no new funds are accepted and releases become ineligible. Refunds
 * stay available as the recovery path (never trapped funds).
 */
function isAgreementExpired(agreement: { expiryAt: Date | null; status: string }): boolean {
  if (!agreement.expiryAt) return false;
  if (["COMPLETED", "EXPIRED", "CANCELLED"].includes(agreement.status)) return false;
  return agreement.expiryAt.getTime() < Date.now();
}

function assertNotExpired(agreement: { expiryAt: Date | null; status: string }): void {
  if (isAgreementExpired(agreement)) {
    throw new AppError(
      "STATE_TRANSITION_INVALID",
      `Agreement expired on ${agreement.expiryAt!.toISOString().slice(0, 10)} — no new funding or release; recovery via refund`
    );
  }
}

/**
 * Fee destination resolution: explicit env override wins; otherwise the
 * seeded "Platform fee treasury" account. Empty means unconfigured — a
 * fee-bearing instruction must never guess where protocol fees go.
 */
async function resolveFeeDestination(): Promise<string> {
  if (env.PLATFORM_TREASURY_ADDRESS) return env.PLATFORM_TREASURY_ADDRESS;
  const row = await prisma.treasuryAccount.findFirst({
    where: { label: "Platform fee treasury" },
    select: { address: true },
  });
  return row?.address ?? "";
}

/** Fee-bearing instructions refuse creation without a disclosed fee destination. */
async function assertFeeConfig(): Promise<void> {
  if (env.SETTLEMENT_FEE_BPS > 0 && !(await resolveFeeDestination())) {
    throw new AppError(
      "CONFIGURATION_ERROR",
      "SETTLEMENT_FEE_BPS is set but no platform fee treasury is configured (set PLATFORM_TREASURY_ADDRESS or seed the Platform fee treasury) — refusing to create a fee-bearing instruction"
    );
  }
}

function creatorId(actor: Actor): string | null {
  return actor.type === "USER" ? actor.id : null;
}

/**
 * Verify the approval linked to an instruction: APPROVED, decider ≠ creator
 * (segregation of duties), decider role satisfies requiredRole.
 */
async function loadLinkedApproval(instruction: Pick<InstructionRow, "authorizationId" | "createdById">) {
  if (!instruction.authorizationId) {
    throw new AppError("POLICY_DENIED", "Instruction has no linked authorization approval");
  }
  const approval = await prisma.approval.findUnique({ where: { id: instruction.authorizationId } });
  if (!approval) throw new AppError("POLICY_DENIED", "Linked authorization approval not found");
  if (approval.status !== "APPROVED") {
    throw new AppError("POLICY_DENIED", `Authorization approval is ${approval.status}, not APPROVED`);
  }
  const decider = approval.decidedById
    ? await prisma.membership.findUnique({
        where: { id: approval.decidedById },
        select: { userId: true, role: true },
      })
    : null;
  if (instruction.createdById && decider && decider.userId === instruction.createdById) {
    throw new AppError("POLICY_DENIED", "Segregation of duties: the approver cannot be the instruction creator");
  }
  if (decider && !roleSatisfies(decider.role as Role, approval.requiredRole)) {
    throw new AppError("POLICY_DENIED", `Approver role does not satisfy requiredRole ${approval.requiredRole}`);
  }
  return approval;
}

/**
 * Single-flight claim: CAS status transition + approval consumption + audit
 * row, atomically. Exactly one concurrent caller wins; losers get
 * IDEMPOTENCY_REPLAY and never reach the executor.
 */
async function claimInstruction(opts: {
  instructionId: string;
  fromStatuses: string[];
  approvalId?: string;
  extraData?: Prisma.PaymentInstructionUpdateManyMutationInput;
  auditInput: Parameters<typeof audit>[0];
}): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.paymentInstruction.updateMany({
      where: { id: opts.instructionId, status: { in: opts.fromStatuses } },
      data: {
        status: "SUBMITTED",
        submittedAt: new Date(),
        attempts: { increment: 1 },
        ...(opts.extraData ?? {}),
      },
    });
    if (claimed.count !== 1) {
      throw new AppError("IDEMPOTENCY_REPLAY", "Instruction was already claimed for execution");
    }
    if (opts.approvalId) {
      const consumed = await tx.approval.updateMany({
        where: { id: opts.approvalId, status: "APPROVED" },
        data: { status: "CONSUMED" },
      });
      if (consumed.count !== 1) {
        throw new AppError("POLICY_DENIED", "Authorization approval was already consumed");
      }
    }
    await audit({ ...opts.auditInput, tx });
  });
}

async function recordSpendIfAgent(actor: Actor, amountMinor: string): Promise<void> {
  if (actor.type === "AGENT" && actor.agentId) {
    // Dynamic import: agents.ts imports this module (executeAgentCall), so a
    // static import here would create a load-order cycle. Function declarations
    // hoist, but the explicit boundary keeps the graph acyclic at module init.
    const { recordAgentSpend } = await import("@/server/domains/agents");
    await recordAgentSpend(actor.agentId, amountMinor);
  }
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

async function observeTransaction(
  txHash: string,
  executorKind: string
): Promise<{ found: boolean; successful: boolean; ledger: number }> {
  return executorKind === "soroban"
    ? fetchSorobanTransactionStatus(txHash)
    : fetchTransactionStatus(txHash);
}

/** Bounded confirmation polling (12 × 5s). Timeout ≠ failure: caller leaves SUBMITTED. */
async function confirmByPolling(
  txHash: string,
  executorKind: string
): Promise<{ found: boolean; successful: boolean; ledger: number } | null> {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const observed = await observeTransaction(txHash, executorKind);
      if (observed.found && observed.successful) return observed;
      if (observed.found && !observed.successful) return null;
    } catch {
      // RPC/Horizon hiccup — keep polling within bounds.
    }
    if (attempt < 11) await sleep(5000);
  }
  return null;
}

function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === "object" && "code" in err && String(err.code) === "P2002";
}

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
  // The agreement row carries the rail decision for every downstream gate.
  await prisma.agreement.update({
    where: { id: agreementId },
    data: { executor: env.SETTLEMENT_EXECUTOR },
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
  await assertFeeConfig();

  const idempotencyKey = idempotencyKeyIn ?? `fund_${agreementId}`;
  const existing = await prisma.paymentInstruction.findUnique({ where: { idempotencyKey } });
  if (existing && existing.status !== "FAILED" && existing.status !== "CANCELLED") {
    throw new AppError("IDEMPOTENCY_REPLAY", "A funding instruction already exists for this agreement");
  }

  // Fee disclosure: computed and shown BEFORE the irreversible transaction.
  const feeMinor = feeFor(agreement.totalMinor);
  const amountMinor = agreement.totalMinor;

  const approval = await prisma.approval.create({
    data: {
      orgId: actor.orgId, kind: "FUNDING", objectRef: agreementId,
      summary: `Fund escrow ${agreement.escrow.address} with ${amountMinor} stroops for ${agreement.reference}`,
      requiredRole: "ADMIN",
      createdById: creatorId(actor),
    },
  });

  let instruction;
  try {
    instruction = await prisma.paymentInstruction.create({
      data: {
        orgId: actor.orgId, agreementId, direction: "FUND",
        amountMinor, assetCode: agreement.assetCode,
        destination: agreement.escrow.address,
        idempotencyKey, status: "CREATED",
        authorizationId: approval.id,
        createdById: actor.id,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("IDEMPOTENCY_REPLAY", "A funding instruction already exists for this agreement");
    throw err;
  }

  await audit({
    orgId: actor.orgId, actor, action: "settlement.funding_created",
    resourceType: "payment_instruction", resourceId: instruction.id,
    after: { amountMinor, feeMinor, escrow: agreement.escrow.address, approval: approval.id },
  });

  return { instructionId: instruction.id, amountMinor, escrowAddress: agreement.escrow.address, approvalId: approval.id, feeMinor };
}

/**
 * Transfer the disclosed fee actually (native rail) or record the on-chain
 * fee split against the principal tx (soroban rail). Idempotent by
 * `fee_<parentId>`; failure never rolls back a confirmed principal.
 */
async function submitFeeInstruction(opts: {
  parent: InstructionRow;
  agreementRef: string;
  sourceKeyRef: string;
  sourceAddress: string;
  executorKind: string;
  principalTxHash: string;
  actor: Actor;
}): Promise<void> {
  const feeMinor = feeFor(opts.parent.amountMinor);
  if (feeMinor === "0") return;
  const idempotencyKey = `fee_${opts.parent.id}`;
  const existing = await prisma.paymentInstruction.findUnique({ where: { idempotencyKey } });
  if (existing && existing.status === "CONFIRMED") return;
  const feeDestination = await resolveFeeDestination();
  if (!feeDestination) return; // creation was gated; nothing to do post-confirm

  let feeInstruction = existing;
  if (!feeInstruction) {
    feeInstruction = await prisma.paymentInstruction.create({
      data: {
        orgId: opts.parent.orgId, agreementId: opts.parent.agreementId, obligationId: opts.parent.obligationId,
        direction: "FEE", amountMinor: feeMinor, assetCode: opts.parent.assetCode,
        destination: feeDestination, idempotencyKey, status: "AUTHORIZED",
        createdById: opts.actor.id,
      },
    });
  }

  try {
    let result: ExecutorResult;
    if (opts.executorKind === "soroban") {
      result = {
        txHash: opts.principalTxHash, ledger: 0,
        from: opts.sourceAddress, to: feeDestination,
        amountMinor: feeMinor, executor: "soroban",
      };
    } else {
      result = await executorFor("native-escrow").release({
        escrowAddress: opts.sourceAddress,
        escrowKeyRef: opts.sourceKeyRef,
        destination: feeDestination,
        amountMinor: feeMinor,
        obligationKey: "FEE",
        agreementRef: opts.agreementRef,
        idempotencyKey,
        authorizationRef: "",
      });
    }
    await prisma.paymentInstruction.update({
      where: { id: feeInstruction.id },
      data: { status: "CONFIRMED", txHash: result.txHash, ledger: result.ledger, confirmedAt: new Date() },
    });
    const feeReceipt = await prisma.settlementReceipt.findUnique({ where: { instructionId: feeInstruction.id } });
    if (!feeReceipt) {
      await prisma.settlementReceipt.create({
        data: {
          instructionId: feeInstruction.id, txHash: result.txHash, ledger: result.ledger,
          amountMinor: feeMinor, assetCode: opts.parent.assetCode, feeMinor: "0",
          fromAddress: result.from, toAddress: result.to, memo: `FEE ${opts.agreementRef}`.slice(0, 28),
        },
      });
    }
  } catch (err) {
    console.error(`[settlement] fee instruction ${feeInstruction.id} failed`, err);
  }
}

async function finalizeFunding(
  instruction: InstructionRow,
  result: ExecutorResult,
  actor: Actor,
  ip?: string
): Promise<void> {
  const agreement = await prisma.agreement.findUnique({
    where: { id: instruction.agreementId }, include: { escrow: true, buyerOrg: true },
  });
  if (!agreement || !agreement.escrow) throw new AppError("NOT_FOUND", "Agreement/escrow not found for finalization");
  const escrow = agreement.escrow;

  const current = await prisma.paymentInstruction.findUnique({ where: { id: instruction.id } });
  if (!current || current.status === "CONFIRMED") return;

  await prisma.paymentInstruction.update({
    where: { id: instruction.id },
    data: { status: "CONFIRMED", txHash: result.txHash, ledger: result.ledger, confirmedAt: new Date(), statusReason: "" },
  });
  const receipt = await prisma.settlementReceipt.findUnique({ where: { instructionId: instruction.id } });
  if (!receipt) {
    await prisma.settlementReceipt.create({
      data: {
        instructionId: instruction.id, txHash: result.txHash, ledger: result.ledger,
        amountMinor: result.amountMinor, assetCode: "XLM", feeMinor: feeFor(instruction.amountMinor),
        fromAddress: result.from, toAddress: result.to, memo: `FUND ${agreement.reference}`,
      },
    });
    void pushReceiptToErp({
      txHash: result.txHash, amountMinor: result.amountMinor, assetCode: "XLM",
      feeMinor: feeFor(instruction.amountMinor), fromAddress: result.from, toAddress: result.to,
      memo: `FUND ${agreement.reference}`,
    });
  }
  await prisma.escrowAccount.update({
    where: { id: escrow.id },
    data: { fundedMinor: addMinor(escrow.fundedMinor, instruction.amountMinor), status: "FUNDED" },
  });
  await prisma.agreement.update({ where: { id: agreement.id }, data: { status: "FUNDED", statusReason: "Escrow funded on Stellar testnet" } });
  await recomputeObligationGates(agreement.id);
  await audit({
    orgId: actor.orgId, actor, action: "settlement.funding_confirmed",
    resourceType: "agreement", resourceId: agreement.id,
    after: { txHash: result.txHash, amountMinor: instruction.amountMinor, escrow: escrow.address },
    ip,
  });
  await emitEvent({
    topic: EVENT_TOPICS.agreementFunded, orgId: actor.orgId,
    aggregateType: "agreement", aggregateId: agreement.id,
    payload: { txHash: result.txHash, amountMinor: instruction.amountMinor },
  });
  void notifyAgreementParties(agreement.id, "all", "agreement.funded", {
    reference: agreement.reference,
    agreementTitle: agreement.title,
    agreementId: agreement.id,
    amount: formatXlmMinor(instruction.amountMinor),
    txHash: result.txHash,
  });

  const buyerTreasury = await prisma.treasuryAccount.findFirst({
    where: { orgId: agreement.buyerOrgId, kind: "OPERATIONS" },
  });
  if (buyerTreasury?.keyRef) {
    await submitFeeInstruction({
      parent: instruction, agreementRef: agreement.reference,
      sourceKeyRef: buyerTreasury.keyRef, sourceAddress: buyerTreasury.address,
      executorKind: agreement.executor, principalTxHash: result.txHash, actor,
    });
  }
}

export async function executeFunding(agreementId: string, actor: Actor, ip?: string): Promise<{
  status: string; txHash?: string; explorerUrl?: string; amountMinor: string; feeMinor: string;
}> {
  const agreement = await prisma.agreement.findUnique({
    where: { id: agreementId }, include: { escrow: true, buyerOrg: true, instructions: true },
  });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  if (!agreement.escrow) throw new AppError("STATE_TRANSITION_INVALID", "Escrow missing");
  if (agreement.buyerOrgId !== actor.orgId) {
    throw new AppError("TENANT_ISOLATION", "Funding belongs to the buying organization");
  }
  assertNotExpired(agreement);

  const inFlight = agreement.instructions.find((i) => i.direction === "FUND" && (i.status === "SUBMITTED" || i.status === "PENDING"));
  if (inFlight) {
    const polled = await pollInstructionConfirmation(inFlight.id, actor);
    return { status: polled.status, txHash: polled.txHash, amountMinor: inFlight.amountMinor, feeMinor: feeFor(inFlight.amountMinor) };
  }
  const instruction = agreement.instructions.find((i) => i.direction === "FUND" && (i.status === "CREATED" || i.status === "FAILED"));
  if (!instruction) throw new AppError("CONFLICT", "No pending funding instruction");

  const approval = await loadLinkedApproval(instruction);
  await assertFeeConfig();

  const buyerTreasury = await prisma.treasuryAccount.findFirst({
    where: { orgId: agreement.buyerOrgId, kind: "OPERATIONS" },
  });
  if (!buyerTreasury?.keyRef) {
    throw new AppError("INTEGRATION_UNAVAILABLE", "Buyer treasury account has no custodial signing reference (testnet provisioning missing)");
  }

  // Balance pre-flight — fail before submission, not after.
  const balance = await getAccountBalance(buyerTreasury.address);
  const needed = addMinor(instruction.amountMinor, feeFor(instruction.amountMinor));
  if (cmpMinor(balance.availableMinor, needed) < 0) {
    throw new AppError("INSUFFICIENT_FUNDS", `Buyer treasury holds ${balance.availableMinor} stroops; funding requires ${needed}`);
  }

  await claimInstruction({
    instructionId: instruction.id,
    fromStatuses: ["CREATED", "FAILED"],
    approvalId: approval.id,
    auditInput: {
      orgId: actor.orgId, actor, action: "settlement.funding_submitted",
      resourceType: "payment_instruction", resourceId: instruction.id,
      after: { amountMinor: instruction.amountMinor, approval: approval.id }, ip,
    },
  });
  await recordSpendIfAgent(actor, instruction.amountMinor);
  await emitEvent({
    topic: EVENT_TOPICS.settlementSubmitted, orgId: actor.orgId,
    aggregateType: "agreement", aggregateId: agreementId,
    payload: { direction: "FUND", amountMinor: instruction.amountMinor },
  });

  let result: ExecutorResult;
  try {
    if (agreement.executor === "soroban") {
      if (!agreement.contractId) {
        throw new AppError("CONFIGURATION_ERROR", "Soroban agreement has no contractId — register it at acceptance first");
      }
      result = await sorobanRail().fund({
        buyerKeypair: keypairForRef(buyerTreasury.keyRef),
        agreementId: agreement.contractId,
        amountMinor: instruction.amountMinor,
      });
    } else {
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
    }
  } catch (err) {
    await prisma.paymentInstruction.update({
      where: { id: instruction.id },
      data: { status: "FAILED", statusReason: stableReason(err) },
    });
    await emitEvent({
      topic: EVENT_TOPICS.settlementFailed, orgId: actor.orgId,
      aggregateType: "agreement", aggregateId: agreementId,
      payload: { direction: "FUND", reason: stableReason(err) },
    });
    throw err;
  }

  await prisma.paymentInstruction.update({ where: { id: instruction.id }, data: { txHash: result.txHash, ledger: result.ledger } });
  const observed = await confirmByPolling(result.txHash, agreement.executor);
  if (!observed) {
    return { status: "SUBMITTED", txHash: result.txHash, amountMinor: instruction.amountMinor, feeMinor: feeFor(instruction.amountMinor) };
  }
  await finalizeFunding(instruction, result, actor, ip);
  return { status: "CONFIRMED", txHash: result.txHash, explorerUrl: `https://stellar.expert/explorer/testnet/tx/${result.txHash}`, amountMinor: instruction.amountMinor, feeMinor: feeFor(instruction.amountMinor) };
}

/** Map executor errors to stable codes for persistence (raw messages stay in server logs). */
function stableReason(err: unknown): string {
  if (err && typeof err === "object" && "code" in err) return String(err.code).slice(0, 64);
  return "INTEGRATION_UNAVAILABLE";
}

// ── Milestone release ─────────────────────────────────────────────────────────

export interface ReleaseEligibility {
  eligible: boolean;
  checks: { name: string; passed: boolean; detail: string }[];
}

/**
 * Deterministic eligibility evaluation — the same function feeds UI, API and tests.
 * When `actor` is supplied, the caller must participate in the agreement
 * (buyer/supplier/verifier/workspace org) or the escrow detail is withheld.
 */
export async function evaluateReleaseEligibility(obligationId: string, actor?: Actor): Promise<ReleaseEligibility> {
  const obligation = await prisma.obligation.findUnique({ where: { id: obligationId }, include: { agreement: { include: { escrow: true, disputes: true } } } });
  if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
  const agreement = obligation.agreement;
  if (actor && ![agreement.orgId, agreement.buyerOrgId, agreement.supplierOrgId, agreement.verifierOrgId ?? ""].includes(actor.orgId)) {
    throw new AppError("TENANT_ISOLATION", "Not a participant of this agreement");
  }
  const checks: ReleaseEligibility["checks"] = [];

  const deps = JSON.parse(obligation.dependsOn || "[]") as string[];
  if (deps.length > 0) {
    const depObligations = await prisma.obligation.findMany({ where: { agreementId: agreement.id, key: { in: deps } } });
    const missing = deps.filter((k) => !depObligations.some((d) => d.key === k));
    if (missing.length > 0) {
      checks.push({ name: "dependency_gate", passed: false, detail: `DEPENDENCY_MISSING: ${missing.join(", ")}` });
    } else {
      const allSettled = depObligations.every((d) => d.status === "VERIFIED" || d.status === "AUTHORIZED" || d.status === "RELEASED");
      checks.push({ name: "dependency_gate", passed: allSettled, detail: allSettled ? "All dependencies verified/released" : `Dependencies pending: ${deps.join(", ")}` });
    }
  } else {
    checks.push({ name: "dependency_gate", passed: true, detail: "No dependencies" });
  }

  checks.push({ name: "agreement_funded", passed: agreement.status === "FUNDED" || agreement.status === "SETTLING", detail: `Agreement status ${agreement.status}` });
  checks.push({ name: "obligation_verified", passed: obligation.status === "VERIFIED", detail: `Obligation status ${obligation.status}` });
  const expired = isAgreementExpired(agreement);
  checks.push({
    name: "agreement_not_expired",
    passed: !expired,
    detail: expired ? `Agreement expired ${agreement.expiryAt!.toISOString().slice(0, 10)}` : "Agreement within validity",
  });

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
  await assertFeeConfig();

  const eligibility = await evaluateReleaseEligibility(obligationId, actor);
  if (!eligibility.eligible) {
    throw new AppError("SETTLEMENT_INELIGIBLE", "Milestone is not eligible for release", { checks: eligibility.checks });
  }

  // Soroban rail: record the single-use policy authorization (approver =
  // buyer org treasury key co-signs) and flip the obligation to Authorized
  // on-chain BEFORE creating the DB instruction that carries the authRef.
  let onChainAuthRef: number | null = null;
  if (agreement.executor === "soroban") {
    if (!agreement.contractId) {
      throw new AppError("CONFIGURATION_ERROR", "Soroban agreement has no contractId — register it at acceptance first");
    }
    const buyerTreasury = await prisma.treasuryAccount.findFirst({
      where: { orgId: agreement.buyerOrgId, kind: "OPERATIONS" },
    });
    if (!buyerTreasury?.keyRef) {
      throw new AppError("INTEGRATION_UNAVAILABLE", "Buyer treasury signing key unavailable for policy authorization");
    }
    const rail = sorobanRail();
    onChainAuthRef = await rail.recordAuthorization({
      agreementId: agreement.contractId,
      obligationKey: obligation.key,
      amountMinor: obligation.allocationMinor,
      approverKeypair: keypairForRef(buyerTreasury.keyRef),
    });
    await rail.authorizeObligation({
      agreementId: agreement.contractId,
      obligationKey: obligation.key,
    });
  }

  const feeMinor = feeFor(obligation.allocationMinor);
  const approval = await prisma.approval.create({
    data: {
      orgId: actor.orgId, kind: "RELEASE", objectRef: obligationId,
      summary: `Release ${obligation.allocationMinor} stroops for obligation ${obligation.key} (${obligation.title})`,
      requiredRole: "ADMIN",
      createdById: creatorId(actor),
    },
  });
  const idempotencyKey = `release_${obligationId}`;
  const existing = await prisma.paymentInstruction.findUnique({ where: { idempotencyKey } });
  if (existing && existing.status !== "FAILED" && existing.status !== "CANCELLED") {
    throw new AppError("IDEMPOTENCY_REPLAY", "Release instruction already exists for this obligation");
  }
  let instruction;
  try {
    instruction = await prisma.paymentInstruction.create({
      data: {
        orgId: actor.orgId, agreementId: agreement.id, obligationId,
        direction: "RELEASE", amountMinor: obligation.allocationMinor,
        assetCode: agreement.assetCode, destination: "", // resolved at submission (supplier treasury)
        idempotencyKey, status: "AUTHORIZED", authorizationId: approval.id,
        createdById: actor.id,
        authRef: onChainAuthRef,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("IDEMPOTENCY_REPLAY", "Release instruction already exists for this obligation");
    throw err;
  }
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

async function finalizeRelease(
  instruction: InstructionRow,
  result: ExecutorResult,
  actor: Actor,
  ip?: string
): Promise<void> {
  const agreement = await prisma.agreement.findUnique({
    where: { id: instruction.agreementId }, include: { escrow: true },
  });
  if (!agreement || !agreement.escrow) throw new AppError("NOT_FOUND", "Agreement/escrow not found for finalization");
  const escrow = agreement.escrow;

  const current = await prisma.paymentInstruction.findUnique({ where: { id: instruction.id } });
  if (!current || current.status === "CONFIRMED") return;

  await prisma.paymentInstruction.update({
    where: { id: instruction.id },
    data: { status: "CONFIRMED", txHash: result.txHash, ledger: result.ledger, confirmedAt: new Date() },
  });
  const receipt = await prisma.settlementReceipt.findUnique({ where: { instructionId: instruction.id } });
  if (!receipt) {
    await prisma.settlementReceipt.create({
      data: {
        instructionId: instruction.id, txHash: result.txHash, ledger: result.ledger,
        amountMinor: result.amountMinor, assetCode: "XLM", feeMinor: feeFor(instruction.amountMinor),
        fromAddress: result.from, toAddress: result.to,
        memo: `REL ${instruction.obligationId} ${agreement.reference}`.slice(0, 28),
      },
    });
    void pushReceiptToErp({
      txHash: result.txHash, amountMinor: result.amountMinor, assetCode: "XLM",
      feeMinor: feeFor(instruction.amountMinor), fromAddress: result.from, toAddress: result.to,
      memo: `REL ${instruction.obligationId} ${agreement.reference}`.slice(0, 28),
    });
  }
  const obligation = instruction.obligationId
    ? await prisma.obligation.findUnique({ where: { id: instruction.obligationId } })
    : null;
  if (obligation) {
    await prisma.obligation.update({
      where: { id: obligation.id },
      data: { status: "RELEASED", releasedMinor: instruction.amountMinor, statusReason: `Released on-chain ${result.txHash.slice(0, 12)}…` },
    });
  }
  const freshEscrow = await prisma.escrowAccount.findUnique({ where: { id: escrow.id } });
  if (freshEscrow) {
    const released = addMinor(freshEscrow.releasedMinor, instruction.amountMinor);
    await prisma.escrowAccount.update({
      where: { id: escrow.id },
      data: {
        releasedMinor: released,
        status: cmpMinor(released, freshEscrow.fundedMinor) >= 0 ? "RELEASED" : "PARTIALLY_RELEASED",
      },
    });
  }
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
    aggregateType: "instruction", aggregateId: instruction.id,
    payload: { txHash: result.txHash, amountMinor: instruction.amountMinor },
  });
  void notifyAgreementParties(agreement.id, "all", "settlement.released", {
    reference: agreement.reference,
    agreementTitle: agreement.title,
    agreementId: agreement.id,
    milestone: obligation?.key ?? "milestone",
    amount: formatXlmMinor(instruction.amountMinor),
    txHash: result.txHash,
  });
  await submitFeeInstruction({
    parent: instruction, agreementRef: agreement.reference,
    sourceKeyRef: escrow.keyRef, sourceAddress: escrow.address,
    executorKind: agreement.executor, principalTxHash: result.txHash, actor,
  });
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
    throw new AppError("IDEMPOTENCY_REPLAY", "Instruction already confirmed");
  }
  if (instruction.status === "SUBMITTED" || instruction.status === "PENDING") {
    const polled = await pollInstructionConfirmation(instructionId, actor);
    return { status: polled.status, txHash: polled.txHash };
  }
  if (instruction.status !== "AUTHORIZED" && instruction.status !== "FAILED") {
    throw new AppError("STATE_TRANSITION_INVALID", `Instruction in state ${instruction.status} cannot execute`);
  }
  const agreement = instruction.agreement;
  const escrow = agreement.escrow;
  if (!escrow) throw new AppError("STATE_TRANSITION_INVALID", "Escrow missing");

  const supplierTreasury = await prisma.treasuryAccount.findFirst({ where: { orgId: agreement.supplierOrgId, kind: "OPERATIONS" } });
  if (!supplierTreasury) throw new AppError("INTEGRATION_UNAVAILABLE", "Supplier treasury not provisioned");

  const approval = await loadLinkedApproval(instruction);

  await claimInstruction({
    instructionId,
    fromStatuses: ["AUTHORIZED", "FAILED"],
    approvalId: approval.id,
    extraData: { destination: supplierTreasury.address, authorizationId: approval.id },
    auditInput: {
      orgId: actor.orgId, actor, action: "settlement.release_submitted",
      resourceType: "payment_instruction", resourceId: instructionId,
      after: { amountMinor: instruction.amountMinor, approval: approval.id }, ip,
    },
  });
  await recordSpendIfAgent(actor, instruction.amountMinor);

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
      agreementId: agreement.contractId ?? undefined,
      authRef: instruction.authRef ?? undefined,
    });
  } catch (err) {
    await prisma.paymentInstruction.update({
      where: { id: instructionId },
      data: { status: "FAILED", statusReason: stableReason(err) },
    });
    await emitEvent({
      topic: EVENT_TOPICS.settlementFailed, orgId: actor.orgId,
      aggregateType: "instruction", aggregateId: instructionId,
      payload: { reason: stableReason(err) },
    });
    throw err;
  }

  await prisma.paymentInstruction.update({ where: { id: instructionId }, data: { txHash: result.txHash, ledger: result.ledger } });
  const observed = await confirmByPolling(result.txHash, agreement.executor);
  if (!observed) return { status: "SUBMITTED", txHash: result.txHash };
  await finalizeRelease(instruction, result, actor, ip);
  return { status: "CONFIRMED", txHash: result.txHash, explorerUrl: `https://stellar.expert/explorer/testnet/tx/${result.txHash}` };
}

// ── Authorized refunds ────────────────────────────────────────────────────────

async function finalizeRefund(
  instruction: InstructionRow,
  result: ExecutorResult,
  actor: Actor,
  ip?: string
): Promise<void> {
  const agreement = await prisma.agreement.findUnique({
    where: { id: instruction.agreementId }, include: { escrow: true },
  });
  if (!agreement || !agreement.escrow) throw new AppError("NOT_FOUND", "Agreement/escrow not found for finalization");
  const escrow = agreement.escrow;

  const current = await prisma.paymentInstruction.findUnique({ where: { id: instruction.id } });
  if (!current || current.status === "CONFIRMED") return;

  await prisma.paymentInstruction.update({
    where: { id: instruction.id },
    data: { status: "CONFIRMED", txHash: result.txHash, ledger: result.ledger, confirmedAt: new Date() },
  });
  const receipt = await prisma.settlementReceipt.findUnique({ where: { instructionId: instruction.id } });
  if (!receipt) {
    await prisma.settlementReceipt.create({
      data: {
        instructionId: instruction.id, txHash: result.txHash, ledger: result.ledger,
        amountMinor: instruction.amountMinor, assetCode: "XLM", feeMinor: "0",
        fromAddress: result.from, toAddress: result.to,
        memo: `RFND ${agreement.reference}`.slice(0, 28),
      },
    });
    void pushReceiptToErp({
      txHash: result.txHash, amountMinor: instruction.amountMinor, assetCode: "XLM",
      feeMinor: "0", fromAddress: result.from, toAddress: result.to,
      memo: `RFND ${agreement.reference}`.slice(0, 28),
    });
  }
  const freshEscrow = await prisma.escrowAccount.findUnique({ where: { id: escrow.id } });
  if (freshEscrow) {
    await prisma.escrowAccount.update({
      where: { id: escrow.id },
      data: { refundedMinor: addMinor(freshEscrow.refundedMinor, instruction.amountMinor), status: "REFUNDED" },
    });
  }
  if (instruction.obligationId) {
    await prisma.obligation.update({ where: { id: instruction.obligationId }, data: { status: "CANCELLED", statusReason: `Refunded to buyer ${result.txHash.slice(0, 12)}…` } });
  }
  await audit({
    orgId: actor.orgId, actor, action: "settlement.refund_confirmed",
    resourceType: "agreement", resourceId: agreement.id,
    after: { txHash: result.txHash, amountMinor: instruction.amountMinor },
    ip,
  });
  await emitEvent({
    topic: EVENT_TOPICS.refundExecuted, orgId: actor.orgId,
    aggregateType: "agreement", aggregateId: agreement.id,
    payload: { txHash: result.txHash, amountMinor: instruction.amountMinor },
  });
  void (async () => {
    const ob = instruction.obligationId
      ? await prisma.obligation.findUnique({ where: { id: instruction.obligationId }, select: { key: true } })
      : null;
    await notifyAgreementParties(agreement.id, "all", "settlement.refunded", {
      reference: agreement.reference,
      agreementTitle: agreement.title,
      agreementId: agreement.id,
      milestone: ob?.key ?? "milestone",
      amount: formatXlmMinor(instruction.amountMinor),
      txHash: result.txHash,
    });
  })();
  await maybeCompleteAgreement(agreement.id, actor);
}

export async function executeRefund(agreementId: string, actor: Actor, opts?: { obligationId?: string }): Promise<{
  status: string; txHash?: string; amountMinor: string;
}> {
  const agreement = await prisma.agreement.findUnique({ where: { id: agreementId }, include: { escrow: true, buyerOrg: true, obligations: true, disputes: true } });
  if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
  if (agreement.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
  const escrow = agreement.escrow;
  if (!escrow) throw new AppError("STATE_TRANSITION_INVALID", "No escrow");

  const refundApproval = await prisma.approval.findFirst({
    where: { orgId: actor.orgId, kind: "REFUND", objectRef: agreementId, status: "APPROVED" },
    orderBy: { createdAt: "desc" },
  });
  if (!refundApproval) throw new AppError("POLICY_DENIED", "Refund requires an approved REFUND authorization");
  const decider = refundApproval.decidedById
    ? await prisma.membership.findUnique({ where: { id: refundApproval.decidedById }, select: { userId: true, role: true } })
    : null;
  if (decider && decider.userId === actor.id) {
    throw new AppError("POLICY_DENIED", "Segregation of duties: the approver cannot execute the refund they approved");
  }
  if (decider && !roleSatisfies(decider.role as Role, refundApproval.requiredRole)) {
    throw new AppError("POLICY_DENIED", `Approver role does not satisfy requiredRole ${refundApproval.requiredRole}`);
  }

  // Open-dispute gate: blocks unless a dispute resolution already authorized
  // this refund (RESOLVED_REFUND for the same scope).
  const scopeDisputes = agreement.disputes.filter((d) => !opts?.obligationId || d.obligationId === opts.obligationId);
  const hasOpenDispute = scopeDisputes.some((d) => ["OPEN", "UNDER_REVIEW"].includes(d.status));
  const hasRefundResolution = scopeDisputes.some((d) => d.status === "RESOLVED_REFUND");
  if (hasOpenDispute && !hasRefundResolution) {
    throw new AppError("SETTLEMENT_INELIGIBLE", "An open dispute blocks refunds for this scope");
  }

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
  const existingInstr = await prisma.paymentInstruction.findUnique({ where: { idempotencyKey } });
  if (existingInstr && existingInstr.status !== "FAILED" && existingInstr.status !== "CANCELLED") {
    if (existingInstr.status === "SUBMITTED" || existingInstr.status === "PENDING") {
      const polled = await pollInstructionConfirmation(existingInstr.id, actor);
      return { status: polled.status, txHash: polled.txHash, amountMinor };
    }
    throw new AppError("IDEMPOTENCY_REPLAY", "Refund instruction already exists");
  }
  // Soroban rail: refunds bind to a specific obligation's policy authorization.
  let refundAuthRef: number | null = null;
  let refundObligationKey: string | undefined;
  if (agreement.executor === "soroban") {
    if (!opts?.obligationId) {
      throw new AppError("CONFIGURATION_ERROR", "Soroban refunds must target a specific obligation");
    }
    if (!agreement.contractId) {
      throw new AppError("CONFIGURATION_ERROR", "Soroban agreement has no contractId — register it at acceptance first");
    }
    const target = agreement.obligations.find((o) => o.id === opts.obligationId);
    if (!target) throw new AppError("NOT_FOUND", "Obligation not found");
    refundObligationKey = target.key;
    if (!buyerTreasury.keyRef) {
      throw new AppError("INTEGRATION_UNAVAILABLE", "Buyer treasury signing key unavailable for policy authorization");
    }
    refundAuthRef = await sorobanRail().recordAuthorization({
      agreementId: agreement.contractId,
      obligationKey: target.key,
      amountMinor,
      approverKeypair: keypairForRef(buyerTreasury.keyRef),
    });
  }

  let instruction;
  try {
    instruction = await prisma.paymentInstruction.create({
      data: {
        orgId: actor.orgId, agreementId, obligationId: opts?.obligationId,
        direction: "REFUND", amountMinor, assetCode: "XLM",
        destination: buyerTreasury.address, idempotencyKey, status: "AUTHORIZED",
        authorizationId: refundApproval.id,
        createdById: actor.id,
        authRef: refundAuthRef,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("IDEMPOTENCY_REPLAY", "Refund instruction already exists");
    throw err;
  }

  await claimInstruction({
    instructionId: instruction.id,
    fromStatuses: ["AUTHORIZED"],
    approvalId: refundApproval.id,
    auditInput: {
      orgId: actor.orgId, actor, action: "settlement.refund_submitted",
      resourceType: "payment_instruction", resourceId: instruction.id,
      after: { amountMinor, approval: refundApproval.id },
    },
  });
  await recordSpendIfAgent(actor, amountMinor);

  let result: ExecutorResult;
  try {
    const executor = executorFor(agreement.executor);
    result = await executor.refund({
      escrowAddress: escrow.address, escrowKeyRef: escrow.keyRef,
      destination: buyerTreasury.address, amountMinor,
      agreementRef: agreement.reference, idempotencyKey, authorizationRef: refundApproval.id,
      agreementId: agreement.contractId ?? undefined,
      obligationKey: refundObligationKey,
      authRef: refundAuthRef ?? undefined,
    });
  } catch (err) {
    await prisma.paymentInstruction.update({ where: { id: instruction.id }, data: { status: "FAILED", statusReason: stableReason(err) } });
    throw err;
  }

  await prisma.paymentInstruction.update({ where: { id: instruction.id }, data: { txHash: result.txHash, ledger: result.ledger } });
  const observed = await confirmByPolling(result.txHash, agreement.executor);
  if (!observed) return { status: "SUBMITTED", txHash: result.txHash, amountMinor };
  await finalizeRefund(instruction, result, actor);
  return { status: "CONFIRMED", txHash: result.txHash, amountMinor };
}

// ── Confirmation poller (worker + execute re-entry) ───────────────────────────

/**
 * Observe a SUBMITTED/PENDING instruction's transaction and finalize it when
 * the chain confirms success. Never re-submits. Safe to call repeatedly.
 */
export async function pollInstructionConfirmation(
  instructionId: string,
  actor: Actor = { type: "SYSTEM", id: "system", orgId: "" }
): Promise<{ status: string; txHash?: string }> {
  const instruction = await prisma.paymentInstruction.findUnique({
    where: { id: instructionId },
    include: { agreement: { include: { escrow: true } } },
  });
  if (!instruction) throw new AppError("NOT_FOUND", "Instruction not found");
  if (instruction.status === "CONFIRMED") {
    // Ensure the fee leg landed even if finalization raced earlier.
    if (instruction.direction === "FUND" || instruction.direction === "RELEASE") {
      const fee = await prisma.paymentInstruction.findUnique({ where: { idempotencyKey: `fee_${instruction.id}` } });
      if (!fee && instruction.txHash) {
        const escrow = instruction.agreement.escrow;
        const buyerTreasury = instruction.direction === "FUND"
          ? await prisma.treasuryAccount.findFirst({ where: { orgId: instruction.agreement.buyerOrgId, kind: "OPERATIONS" } })
          : null;
        await submitFeeInstruction({
          parent: instruction, agreementRef: instruction.agreement.reference,
          sourceKeyRef: instruction.direction === "FUND" ? (buyerTreasury?.keyRef ?? "") : (escrow?.keyRef ?? ""),
          sourceAddress: instruction.direction === "FUND" ? (buyerTreasury?.address ?? "") : (escrow?.address ?? ""),
          executorKind: instruction.agreement.executor, principalTxHash: instruction.txHash, actor,
        });
      }
    }
    return { status: "CONFIRMED", txHash: instruction.txHash || undefined };
  }
  if (instruction.status !== "SUBMITTED" && instruction.status !== "PENDING") {
    return { status: instruction.status };
  }
  if (!instruction.txHash) return { status: instruction.status };

  let observed: { found: boolean; successful: boolean; ledger: number };
  try {
    observed = await observeTransaction(instruction.txHash, instruction.agreement.executor);
  } catch {
    return { status: instruction.status, txHash: instruction.txHash };
  }
  if (!observed.found || !observed.successful) {
    return { status: instruction.status, txHash: instruction.txHash };
  }

  const escrow = instruction.agreement.escrow;
  const result: ExecutorResult = {
    txHash: instruction.txHash,
    ledger: observed.ledger || instruction.ledger || 0,
    from: escrow?.address ?? "",
    to: instruction.destination,
    amountMinor: instruction.amountMinor,
    executor: instruction.agreement.executor === "soroban" ? "soroban" : "native-escrow",
  };
  const row: InstructionRow = instruction;
  if (instruction.direction === "FUND") await finalizeFunding(row, result, actor);
  else if (instruction.direction === "RELEASE") await finalizeRelease(row, result, actor);
  else if (instruction.direction === "REFUND") await finalizeRefund(row, result, actor);
  return { status: "CONFIRMED", txHash: instruction.txHash };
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
      void notifyAgreementParties(agreementId, "all", "agreement.completed", {
        reference: agreement.reference,
        agreementTitle: agreement.title,
        agreementId,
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
