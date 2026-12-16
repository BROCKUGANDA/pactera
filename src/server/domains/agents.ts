// ─────────────────────────────────────────────────────────────────────────────
// AgentOS — agent registration, policy engine, execution log.
//
// THE HARD RULE: an agent's decision-making is separate from financial
// authority. Every consequential action passes evaluateAgentPolicy(), which is
// deterministic and cannot be modified by the agent. An agent can never:
//   - increase its own budget or thresholds,
//   - grant itself permissions,
//   - approve its own disputed work,
//   - bypass organization authorization (RELEASE/REFUND/FUNDING still require
//     the human approval gate through the settlement domain).
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit, canonicalJson } from "@/server/audit";
import { emitEvent, EVENT_TOPICS } from "@/server/events";
import type { Actor } from "@/server/rbac";
import { z } from "zod";
import { addMinor, cmpMinor } from "@/lib/money";
import { randomToken } from "@/server/crypto";
import { notifyOrgAdmins } from "@/server/email/dispatch";
import { Keypair } from "@stellar/stellar-sdk";
import { env } from "@/server/config";

export const AGENT_KINDS = [
  "PROCUREMENT", "NEGOTIATION", "AGREEMENT", "TREASURY",
  "SETTLEMENT", "VERIFICATION", "RISK", "COMPLIANCE", "RECONCILIATION", "NETWORK",
] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export const AgentPolicySchema = z.object({
  maxTxAmountMinor: z.string().regex(/^\d+$/),
  dailyBudgetMinor: z.string().regex(/^\d+$/),
  monthlyBudgetMinor: z.string().regex(/^\d+$/),
  approvedAssets: z.array(z.string()).default(["XLM"]),
  approvedRecipients: z.array(z.string()).default([]),
  permittedOperations: z.array(z.string()).default([]),
  approvalThresholdMinor: z.string().regex(/^\d+$/),
  requiresHumanApproval: z.boolean().default(true),
  expiresAt: z.string().datetime().nullable().optional(),
});
export type AgentPolicyInput = z.infer<typeof AgentPolicySchema>;

export async function registerAgent(
  input: { name: string; kind: AgentKind; note?: string; policy: AgentPolicyInput },
  actor: Actor,
  ip?: string
): Promise<{ id: string; publicKey: string }> {
  const kp = Keypair.random();
  await prisma.devVault.create({
    data: {
      ref: `agent_${kp.publicKey().slice(0, 20)}`,
      encrypted: (await import("@/server/crypto")).encryptSecret(kp.secret(), env.DATA_ENCRYPTION_KEY),
      note: `Agent identity key for ${input.name} — TESTNET ONLY`,
    },
  });
  const agent = await prisma.agent.create({
    data: {
      orgId: actor.orgId,
      name: input.name,
      kind: input.kind,
      note: input.note ?? "",
      publicKey: kp.publicKey(),
      createdById: actor.id,
      status: "ACTIVE",
      policy: {
        create: {
          version: 1,
          maxTxAmountMinor: input.policy.maxTxAmountMinor,
          dailyBudgetMinor: input.policy.dailyBudgetMinor,
          monthlyBudgetMinor: input.policy.monthlyBudgetMinor,
          approvedAssets: JSON.stringify(input.policy.approvedAssets),
          approvedRecipients: JSON.stringify(input.policy.approvedRecipients),
          permittedOperations: JSON.stringify(input.policy.permittedOperations),
          approvalThresholdMinor: input.policy.approvalThresholdMinor,
          requiresHumanApproval: input.policy.requiresHumanApproval,
          expiresAt: input.policy.expiresAt ? new Date(input.policy.expiresAt) : null,
        },
      },
    },
    include: { policy: true },
  });
  await audit({
    orgId: actor.orgId, actor, action: "agent.registered",
    resourceType: "agent", resourceId: agent.id,
    after: { name: input.name, kind: input.kind, policy: canonicalJson(input.policy), publicKey: kp.publicKey() },
    ip,
  });
  await emitEvent({
    topic: EVENT_TOPICS.agentRegistered, orgId: actor.orgId,
    aggregateType: "agent", aggregateId: agent.id,
    payload: { name: input.name, kind: input.kind },
  });
  return { id: agent.id, publicKey: kp.publicKey() };
}

export interface PolicyDecision {
  allowed: boolean;
  requiresHumanApproval: boolean;
  reasons: string[];
  policyVersion: number;
}

/**
 * Deterministic policy evaluation. Called by the agent runtime BEFORE any
 * consequential tool execution. The decision record is persisted with the
 * execution so reviews can reconstruct exactly why an action was allowed or
 * blocked.
 */
export async function evaluateAgentPolicy(agentId: string, attempt: {
  operation: string;
  amountMinor?: string;
  assetCode?: string;
  recipient?: string;
}): Promise<PolicyDecision> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId }, include: { policy: true } });
  const reasons: string[] = [];
  if (!agent) return { allowed: false, requiresHumanApproval: false, reasons: ["Agent not found"], policyVersion: 0 };
  const policy = agent.policy;
  if (!policy) return { allowed: false, requiresHumanApproval: false, reasons: ["No policy attached"], policyVersion: 0 };

  if (agent.status !== "ACTIVE") reasons.push(`Agent status is ${agent.status}`);
  if (policy.revokedAt) reasons.push("Policy revoked");
  if (policy.expiresAt && policy.expiresAt < new Date()) reasons.push("Policy expired");

  const ops = JSON.parse(policy.permittedOperations || "[]") as string[];
  if (!ops.includes(attempt.operation)) reasons.push(`Operation ${attempt.operation} not in permittedOperations`);

  if (attempt.amountMinor) {
    if (cmpMinor(attempt.amountMinor, policy.maxTxAmountMinor) > 0) {
      reasons.push(`Amount ${attempt.amountMinor} exceeds per-transaction limit ${policy.maxTxAmountMinor}`);
    }
    const todayKey = new Date().toISOString().slice(0, 10);
    const monthKey = todayKey.slice(0, 7);
    const daySpend = await prisma.agentSpend.findUnique({
      where: { agentId_periodKind_periodKey: { agentId, periodKind: "DAY", periodKey: todayKey } },
    });
    const monthSpend = await prisma.agentSpend.findUnique({
      where: { agentId_periodKind_periodKey: { agentId, periodKind: "MONTH", periodKey: monthKey } },
    });
    // Attempted amount counts against the budget (spent + attempt, missing row = 0 spent).
    if (cmpMinor(addMinor(daySpend?.spentMinor ?? "0", attempt.amountMinor), policy.dailyBudgetMinor) > 0) {
      reasons.push("Daily budget exhausted");
    }
    if (cmpMinor(addMinor(monthSpend?.spentMinor ?? "0", attempt.amountMinor), policy.monthlyBudgetMinor) > 0) {
      reasons.push("Monthly budget exhausted");
    }
  }
  if (attempt.assetCode) {
    const assets = JSON.parse(policy.approvedAssets || "[]") as string[];
    if (!assets.includes(attempt.assetCode)) reasons.push(`Asset ${attempt.assetCode} not approved`);
  }
  if (attempt.recipient) {
    const recipients = JSON.parse(policy.approvedRecipients || "[]") as string[];
    if (recipients.length > 0 && !recipients.includes(attempt.recipient)) {
      reasons.push("Recipient not on approved list");
    }
  }
  // Human-approval escalation applies ONLY when every other check passed —
  // an out-of-policy operation is blocked outright, never escalated.
  if (
    reasons.length === 0 &&
    attempt.amountMinor &&
    cmpMinor(attempt.amountMinor, policy.approvalThresholdMinor) > 0 &&
    policy.requiresHumanApproval
  ) {
    return { allowed: true, requiresHumanApproval: true, reasons: ["Above approval threshold — human approval required"], policyVersion: policy.version };
  }
  return {
    allowed: reasons.length === 0,
    requiresHumanApproval: false,
    reasons,
    policyVersion: policy.version,
  };
}

/** Record an agent execution with its policy decision — the full audit trail. */
export async function recordExecution(agentId: string, exec: {
  tool: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  decision: PolicyDecision;
  status?: "OK" | "BLOCKED_BY_POLICY" | "FAILED" | "REQUIRES_APPROVAL";
  txHash?: string;
  correlationId?: string;
}): Promise<{ id: string }> {
  const status =
    exec.status ??
    (!exec.decision.allowed ? "BLOCKED_BY_POLICY" : exec.decision.requiresHumanApproval ? "REQUIRES_APPROVAL" : "OK");
  const row = await prisma.agentExecution.create({
    data: {
      agentId,
      tool: exec.tool,
      input: canonicalJson(exec.input),
      output: canonicalJson(exec.output),
      status,
      policyDecision: canonicalJson(exec.decision),
      txHash: exec.txHash ?? "",
      correlationId: exec.correlationId ?? randomToken(8),
    },
  });
  const agentRow = await prisma.agent.findUnique({ where: { id: agentId }, select: { orgId: true } });
  await emitEvent({
    topic: status === "BLOCKED_BY_POLICY" ? EVENT_TOPICS.agentBlocked : EVENT_TOPICS.agentExecution,
    orgId: agentRow?.orgId ?? "",
    aggregateType: "agent", aggregateId: agentId,
    payload: { tool: exec.tool, status, reasons: exec.decision.reasons },
  });
  return { id: row.id };
}

/** Update agent policy — ONLY reachable by human ADMIN/OWNER via RBAC-guarded API. */
export async function updateAgentPolicy(agentId: string, input: AgentPolicyInput, actor: Actor, ip?: string): Promise<{ version: number }> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId }, include: { policy: true } });
  if (!agent) throw new AppError("NOT_FOUND", "Agent not found");
  if (agent.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agent belongs to another workspace");
  if (actor.type !== "USER") {
    throw new AppError("POLICY_DENIED", "Agents cannot modify their own authorization boundaries");
  }
  const version = (agent.policy?.version ?? 0) + 1;
  const policyData = {
    version,
    maxTxAmountMinor: input.maxTxAmountMinor,
    dailyBudgetMinor: input.dailyBudgetMinor,
    monthlyBudgetMinor: input.monthlyBudgetMinor,
    approvedAssets: JSON.stringify(input.approvedAssets),
    approvedRecipients: JSON.stringify(input.approvedRecipients),
    permittedOperations: JSON.stringify(input.permittedOperations),
    approvalThresholdMinor: input.approvalThresholdMinor,
    requiresHumanApproval: input.requiresHumanApproval,
    expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    revokedAt: null,
  };
  if (agent.policy) {
    await prisma.agentPolicy.update({ where: { agentId }, data: policyData });
  } else {
    await prisma.agentPolicy.create({ data: { agentId, ...policyData } });
  }
  await audit({
    orgId: actor.orgId, actor, action: "agent.policy_updated",
    resourceType: "agent", resourceId: agentId,
    before: { version: version - 1 },
    after: { version, policy: canonicalJson(input) },
    ip,
  });
  await emitEvent({
    topic: EVENT_TOPICS.agentPolicyUpdated, orgId: actor.orgId,
    aggregateType: "agent", aggregateId: agentId,
    payload: { version },
  });
  return { version };
}

export async function revokeAgent(agentId: string, actor: Actor, ip?: string): Promise<void> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId } });
  if (!agent) throw new AppError("NOT_FOUND", "Agent not found");
  if (agent.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agent belongs to another workspace");
  if (actor.type !== "USER") throw new AppError("POLICY_DENIED", "Agents cannot revoke themselves or others");
  await prisma.agent.update({ where: { id: agentId }, data: { status: "REVOKED", revokedAt: new Date() } });
  await prisma.agentPolicy.updateMany({ where: { agentId }, data: { revokedAt: new Date() } });
  await audit({
    orgId: actor.orgId, actor, action: "agent.revoked",
    resourceType: "agent", resourceId: agentId, after: { revokedAt: new Date().toISOString() },
    ip,
  });
}

export async function recordAgentSpend(
  agentId: string,
  amountMinor: string,
  tx?: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]
): Promise<void> {
  const client = tx ?? prisma;
  const todayKey = new Date().toISOString().slice(0, 10);
  const monthKey = todayKey.slice(0, 7);
  for (const [kind, key] of [["DAY", todayKey], ["MONTH", monthKey]] as const) {
    const existing = await client.agentSpend.findUnique({
      where: { agentId_periodKind_periodKey: { agentId, periodKind: kind, periodKey: key } },
    });
    if (existing) {
      await client.agentSpend.update({
        where: { id: existing.id },
        data: { spentMinor: (BigInt(existing.spentMinor) + BigInt(amountMinor)).toString(), txCount: { increment: 1 } },
      });
    } else {
      await client.agentSpend.create({
        data: { agentId, periodKind: kind, periodKey: key, spentMinor: amountMinor, txCount: 1 },
      });
    }
  }
}

/**
 * Execute a paid-API purchase through the x402/MPP sidecar — ONLY after the
 * deterministic policy gate allows it. The human caller triggers execution
 * via an agent.admin-guarded route; agents themselves hold no API authority.
 * Spend + execution are recorded with the settlement tx hash.
 */
export async function executeAgentCall(
  agentId: string,
  input: { kind: "x402" | "mpp-charge"; ref?: string },
  actor: Actor,
  ip?: string
): Promise<{ txHash: string; kind: string; amountMinor: string }> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId } });
  if (!agent) throw new AppError("NOT_FOUND", "Agent not found");
  if (agent.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Agent belongs to another workspace");
  if (actor.type !== "USER") throw new AppError("POLICY_DENIED", "Only a human operator may execute agent purchases");

  const amountMinor = input.kind === "x402" ? "500000" : "10000"; // $0.05 / $0.001 USDC at 7dp
  const decision = await evaluateAgentPolicy(agentId, {
    operation: "paid_api.purchase",
    amountMinor,
    assetCode: "USDC",
  });
  if (!decision.allowed || decision.requiresHumanApproval) {
    await recordExecution(agentId, {
      tool: `paid_api.purchase:${input.kind}`,
      input: { kind: input.kind, ref: input.ref ?? "", amountMinor, assetCode: "USDC" },
      output: {},
      decision,
      status: decision.requiresHumanApproval ? "REQUIRES_APPROVAL" : "BLOCKED_BY_POLICY",
    });
    void notifyOrgAdmins(actor.orgId, "agent.policy_denied", {
      agentName: agent.name,
      operation: "paid_api.purchase",
      reason: decision.requiresHumanApproval
        ? "Purchase exceeds the agent approval threshold — human approval required"
        : decision.reasons.join("; ") || "Policy denied",
    });
    throw new AppError(
      "POLICY_DENIED",
      decision.requiresHumanApproval
        ? "Purchase exceeds the agent approval threshold — human approval flow required"
        : `Agent policy denied purchase: ${decision.reasons.join("; ")}`
    );
  }

  if (!env.PAID_API_URL || !env.PAID_API_INTERNAL_SECRET) {
    throw new AppError("CONFIGURATION_ERROR", "Paid-API sidecar not configured (PAID_API_URL / PAID_API_INTERNAL_SECRET)");
  }
  let purchase: { txHash: string };
  try {
    const res = await fetch(`${env.PAID_API_URL}/internal/purchase`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-internal-secret": env.PAID_API_INTERNAL_SECRET,
      },
      body: JSON.stringify({ kind: input.kind, ref: input.ref ?? "" }),
      // Sidecar purchase includes facilitator negotiation + confirmation polling.
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      throw new Error(`sidecar responded ${res.status}: ${detail}`);
    }
    purchase = z.object({ txHash: z.string().min(1) }).parse(await res.json());
  } catch (err) {
    await recordExecution(agentId, {
      tool: `paid_api.purchase:${input.kind}`,
      input: { kind: input.kind, ref: input.ref ?? "", amountMinor },
      output: { error: err instanceof Error ? err.message.slice(0, 200) : "sidecar failure" },
      decision,
      status: "FAILED",
    });
    throw new AppError("INTEGRATION_UNAVAILABLE", "Paid-API sidecar purchase failed");
  }

  await recordAgentSpend(agentId, amountMinor);
  await recordExecution(agentId, {
    tool: `paid_api.purchase:${input.kind}`,
    input: { kind: input.kind, ref: input.ref ?? "", amountMinor, assetCode: "USDC" },
    output: { txHash: purchase.txHash },
    decision,
    status: "OK",
    txHash: purchase.txHash,
  });
  await audit({
    orgId: actor.orgId, actor, action: "agent.paid_purchase",
    resourceType: "agent", resourceId: agentId,
    after: { kind: input.kind, amountMinor, txHash: purchase.txHash }, ip,
  });
  void notifyOrgAdmins(actor.orgId, "agent.purchase_settled", {
    agentName: agent.name,
    kind: input.kind,
    amount: `$${(Number(amountMinor) / 10_000_000).toFixed(3)} USDC`,
    txHash: purchase.txHash,
  });
  return { txHash: purchase.txHash, kind: input.kind, amountMinor };
}

export async function listAgentsForOrg(orgId: string) {
  return prisma.agent.findMany({
    where: { orgId },
    include: { policy: true, executions: { orderBy: { createdAt: "desc" }, take: 10 }, spend: true },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

export async function listExecutionsForOrg(orgId: string, limit = 100) {
  const agents = await prisma.agent.findMany({ where: { orgId }, select: { id: true, name: true, kind: true } });
  const ids = agents.map((a) => a.id);
  const executions = await prisma.agentExecution.findMany({
    where: { agentId: { in: ids } },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { agent: { select: { name: true, kind: true } } },
  });
  return executions;
}

export const DEFAULT_AGENT_OPERATIONS: Record<AgentKind, string[]> = {
  PROCUREMENT: ["rfq.create", "supplier.search", "quote.request"],
  NEGOTIATION: ["quote.evaluate", "counteroffer.draft"],
  AGREEMENT: ["agreement.draft", "agreement.read"],
  TREASURY: ["treasury.observe", "forecast.compute"],
  SETTLEMENT: ["settlement.prepare"],
  VERIFICATION: ["evidence.precheck", "completeness.evaluate"],
  RISK: ["anomaly.scan", "policy.evaluate"],
  COMPLIANCE: ["screening.run", "policy.evaluate"],
  RECONCILIATION: ["reconciliation.match", "ledger.observe"],
  NETWORK: ["integration.health", "webhook.test"],
};
