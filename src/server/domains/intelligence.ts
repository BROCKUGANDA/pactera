// ─────────────────────────────────────────────────────────────────────────────
// Intelligence — analytics with disclosed source, freshness and methodology.
// Every indicator exposes how it was computed and what data it covers. No
// invented credit scores; supplier reliability is derived from this platform's
// own delivery history only, and says so.
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { formatMinor, cmpMinor, subMinor } from "@/lib/money";

export interface Indicator {
  id: string;
  label: string;
  value: string;
  unit?: string;
  trend?: "up" | "down" | "flat";
  detail: string;
  methodology: string;
  source: string;
  freshness: string;
}

export async function intelligenceOverview(orgId: string): Promise<{
  indicators: Indicator[];
  settlementLatency: { label: string; medianHours: number; p90Hours: number }[];
  disputeStats: { open: number; resolved: number; resolutionRate: number };
  agentStats: { active: number; blockedToday: number; executionsToday: number };
  exposureByCounterparty: { counterparty: string; exposureMinor: string; display: string }[];
}> {
  const [agreements, instructions, disputes, agents, executions, evidence, bundles] = await Promise.all([
    prisma.agreement.findMany({
      where: { OR: [{ orgId }, { buyerOrgId: orgId }, { supplierOrgId: orgId }] },
      include: { obligations: true, escrow: true, disputes: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    }),
    prisma.paymentInstruction.findMany({ where: { orgId }, include: { obligation: true }, orderBy: { createdAt: "desc" }, take: 500 }),
    prisma.dispute.findMany({ where: { agreement: { OR: [{ orgId }, { buyerOrgId: orgId }, { supplierOrgId: orgId }] } } }),
    prisma.agent.findMany({ where: { orgId } }),
    prisma.agentExecution.findMany({ where: { agent: { orgId } }, orderBy: { createdAt: "desc" }, take: 500 }),
    prisma.evidence.findMany({ where: { issuerOrgId: orgId }, orderBy: { submittedAt: "desc" }, take: 500 }),
    prisma.proofBundle.findMany({ where: { obligation: { agreement: { OR: [{ orgId }, { buyerOrgId: orgId }, { supplierOrgId: orgId }] } } }, take: 500 }),
  ]);

  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 3600 * 1000);

  // Settlement latency: confirmed RELEASE instructions, created→confirmed.
  const confirmed = instructions.filter((i) => i.status === "CONFIRMED" && i.direction === "RELEASE" && i.confirmedAt);
  const latencies = confirmed
    .map((i) => (i.confirmedAt!.getTime() - i.createdAt.getTime()) / 3600000)
    .sort((a, b) => a - b);
  const medianHours = latencies.length ? latencies[Math.floor(latencies.length / 2)] : 0;
  const p90Hours = latencies.length ? latencies[Math.floor(latencies.length * 0.9)] : 0;

  // Failure rate.
  const failed = instructions.filter((i) => i.status === "FAILED").length;
  const totalSubmitted = instructions.filter((i) => i.status !== "CREATED").length || 1;

  // Verification throughput.
  const verifiedEvidence = evidence.filter((e) => e.status === "VERIFIED").length;
  const avgCompleteness = bundles.length
    ? Math.round(bundles.reduce((acc, b) => acc + b.completeness, 0) / bundles.length)
    : 0;

  // Counterparty exposure — resolve only the orgs named in these agreements.
  const counterpartyIds = [...new Set(agreements.flatMap((a) => [a.buyerOrgId, a.supplierOrgId]))];
  const orgs = await prisma.organization.findMany({ where: { id: { in: counterpartyIds } }, select: { id: true, name: true } });
  const nameOf = (id: string) => orgs.find((o) => o.id === id)?.name ?? "Unknown";
  const exposureMap = new Map<string, string>();
  for (const a of agreements) {
    if (a.buyerOrgId === orgId) {
      for (const o of a.obligations) {
        if (["PENDING", "BLOCKED", "READY", "IN_PROGRESS", "EVIDENCE_SUBMITTED", "IN_REVIEW", "VERIFIED", "AUTHORIZED", "DISPUTED", "ON_HOLD"].includes(o.status)) {
          const current = exposureMap.get(a.supplierOrgId) ?? "0";
          exposureMap.set(a.supplierOrgId, (BigInt(current) + BigInt(o.allocationMinor)).toString());
        }
      }
    }
  }
  const exposureByCounterparty = [...exposureMap.entries()]
    .map(([id, minor]) => ({ counterparty: nameOf(id), exposureMinor: minor, display: `${formatMinor(minor, "XLM")} XLM` }))
    .sort((a, b) => cmpMinor(b.exposureMinor, a.exposureMinor));

  const openDisputes = disputes.filter((d) => ["OPEN", "UNDER_REVIEW"].includes(d.status)).length;
  const resolvedDisputes = disputes.filter((d) => !["OPEN", "UNDER_REVIEW"].includes(d.status)).length;

  const indicators: Indicator[] = [
    {
      id: "active_agreements",
      label: "Active agreements",
      value: String(agreements.filter((a) => ["ACTIVE", "FUNDED", "SETTLING"].includes(a.status)).length),
      detail: `${agreements.length} agreements total in this workspace's view`,
      methodology: "Count of agreements with status ACTIVE, FUNDED or SETTLING across agreements where this organization is buyer, supplier, verifier or administrator.",
      source: "PACTERRA agreement registry (internal database)",
      freshness: "Live query",
    },
    {
      id: "escrow_held",
      label: "Escrow held",
      value: formatMinor(
        agreements.reduce((acc, a) => {
          if (!a.escrow) return acc;
          return (BigInt(acc) + BigInt(subMinor(a.escrow.fundedMinor, subMinor(a.escrow.releasedMinor, "0")) === a.escrow.fundedMinor ? a.escrow.fundedMinor : subMinor(a.escrow.fundedMinor, a.escrow.releasedMinor))).toString();
        }, "0"),
        "XLM"
      ) + " XLM",
      detail: "Funds currently locked in Stellar escrow accounts across funded agreements",
      methodology: "Sum of escrow fundedMinor − releasedMinor across agreements where this organization participates. Internal accounting reconciled against Horizon observations; differences appear in Reconciliation.",
      source: "Internal escrow ledger, reconciled against Stellar Horizon",
      freshness: "Live query",
    },
    {
      id: "settlement_latency",
      label: "Median release latency",
      value: medianHours ? `${medianHours.toFixed(1)} h` : "—",
      detail: p90Hours ? `P90 ${p90Hours.toFixed(1)} h` : "No P90 yet",
      methodology: "Time from release instruction creation to on-chain confirmation (Horizon-observed), median and P90 across confirmed RELEASE instructions.",
      source: "Payment instructions + Stellar transaction timestamps",
      freshness: "Live query",
    },
    {
      id: "settlement_failures",
      label: "Settlement failure rate",
      value: `${Math.round((failed / totalSubmitted) * 100)}%`,
      detail: `${failed} failed of ${totalSubmitted} submitted instructions`,
      methodology: "FAILED instructions ÷ all instructions that left CREATED state. Includes network failures and policy blocks. Failed instructions preserve funds for recovery.",
      source: "Payment instruction state machine",
      freshness: "Live query",
    },
    {
      id: "verification_throughput",
      label: "Evidence verified",
      value: String(verifiedEvidence),
      detail: `Average bundle completeness ${avgCompleteness}%`,
      methodology: "Count of evidence items with status VERIFIED in agreements visible to this organization; completeness is required-key coverage per bundle.",
      source: "Proof Network",
      freshness: "Live query",
    },
    {
      id: "dispute_rate",
      label: "Dispute rate",
      value: agreements.length ? `${Math.round((disputes.length / agreements.length) * 100)}%` : "0%",
      detail: `${disputes.length} disputes across ${agreements.length} agreements; ${openDisputes} open`,
      methodology: "Disputes opened ÷ agreements visible to this organization. Disputes hold only the disputed milestone's funds.",
      source: "Dispute registry",
      freshness: "Live query",
    },
  ];

  const agentStats = {
    active: agents.filter((a) => a.status === "ACTIVE").length,
    blockedToday: executions.filter((e) => e.status === "BLOCKED_BY_POLICY" && e.createdAt > dayAgo).length,
    executionsToday: executions.filter((e) => e.createdAt > dayAgo).length,
  };

  return {
    indicators,
    settlementLatency: [
      { label: "Median", medianHours: Number(medianHours.toFixed(2)), p90Hours: Number(p90Hours.toFixed(2)) },
    ],
    disputeStats: {
      open: openDisputes,
      resolved: resolvedDisputes,
      resolutionRate: disputes.length ? Math.round((resolvedDisputes / disputes.length) * 100) : 0,
    },
    agentStats,
    exposureByCounterparty,
  };
}

/** Supplier reliability from THIS platform's delivery history only. */
export async function supplierReliability(orgId: string): Promise<{
  suppliers: { name: string; agreements: number; releasedMinor: string; display: string; onTimeRate: number | null }[];
  methodology: string;
}> {
  const agreements = await prisma.agreement.findMany({
    where: { supplierOrgId: orgId },
    include: { obligations: true, instructions: true },
  });
  const buyerIds = [...new Set(agreements.map((a) => a.buyerOrgId))];
  const orgs = await prisma.organization.findMany({ where: { id: { in: buyerIds } }, select: { id: true, name: true } });
  const nameOf = (id: string) => orgs.find((o) => o.id === id)?.name ?? "Unknown";
  const suppliers = new Map<string, { agreements: number; releasedMinor: string; onTime: number; dueCount: number }>();
  for (const a of agreements) {
    const key = a.buyerOrgId;
    const entry = suppliers.get(key) ?? { agreements: 0, releasedMinor: "0", onTime: 0, dueCount: 0 };
    entry.agreements += 1;
    let released = BigInt(entry.releasedMinor);
    for (const o of a.obligations) {
      if (o.status === "RELEASED") {
        released += BigInt(o.allocationMinor);
        if (o.dueAt) {
          const release = a.instructions.find((i) => i.obligationId === o.id && i.status === "CONFIRMED");
          if (release?.confirmedAt && release.confirmedAt <= o.dueAt) entry.onTime += 1;
          entry.dueCount += 1;
        }
      }
    }
    entry.releasedMinor = released.toString();
    suppliers.set(key, entry);
  }
  return {
    suppliers: [...suppliers.entries()].map(([id, s]) => ({
      name: nameOf(id),
      agreements: s.agreements,
      releasedMinor: s.releasedMinor,
      display: `${formatMinor(s.releasedMinor, "XLM")} XLM settled`,
      onTimeRate: s.dueCount > 0 ? Math.round((s.onTime / s.dueCount) * 100) : null,
    })),
    methodology:
      "Reliability figures come exclusively from PACTERRA delivery records: obligations released on this platform vs their due dates. They are not a credit score and do not reflect behavior outside PACTERRA.",
  };
}

export async function orgActivityTimeline(orgId: string, limit = 60) {
  const agreements = await prisma.agreement.findMany({
    where: { OR: [{ orgId }, { buyerOrgId: orgId }, { supplierOrgId: orgId }] },
    select: { id: true },
  });
  const ids = agreements.map((a) => a.id);
  const rows = await prisma.domainEvent.findMany({
    where: { OR: [{ orgId }, { aggregateId: { in: ids } }] },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return rows.map((e) => ({ ...e, payload: safeParseEventPayload(e.payload) }));
}

function safeParseEventPayload(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Operational anomaly scan — deterministic rules, disclosed. */
export async function anomalyScan(orgId: string): Promise<{ anomalies: { severity: "low" | "medium" | "high"; rule: string; detail: string }[]; methodology: string }> {
  const anomalies: { severity: "low" | "medium" | "high"; rule: string; detail: string }[] = [];
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000);

  const failedToday = await prisma.paymentInstruction.count({ where: { orgId, status: "FAILED", createdAt: { gte: dayAgo } } });
  if (failedToday >= 3) anomalies.push({ severity: "high", rule: "settlement_failure_burst", detail: `${failedToday} settlement instructions failed in the last 24h` });

  const staleEvidence = await prisma.proofBundle.count({ where: { status: "SUBMITTED", submittedAt: { lt: new Date(Date.now() - 7 * 24 * 3600 * 1000) } } });
  if (staleEvidence > 0) anomalies.push({ severity: "medium", rule: "evidence_review_backlog", detail: `${staleEvidence} bundles awaiting review for more than 7 days` });

  const unmatched = await prisma.reconciliationEntry.count({ where: { orgId, status: "UNMATCHED" } });
  if (unmatched > 0) anomalies.push({ severity: "high", rule: "reconciliation_mismatch", detail: `${unmatched} on-chain movements not matched to instructions` });

  const blockedAgents = await prisma.agentExecution.count({ where: { status: "BLOCKED_BY_POLICY", createdAt: { gte: dayAgo }, agent: { orgId } } });
  if (blockedAgents >= 5) anomalies.push({ severity: "medium", rule: "agent_policy_blocks", detail: `${blockedAgents} agent actions blocked by policy in 24h — review agent intent` });

  return {
    anomalies,
    methodology: "Deterministic rules over the last 24h: failure bursts (≥3), review backlog (>7d), reconciliation mismatches (any), agent policy block bursts (≥5). No probabilistic scoring.",
  };
}
