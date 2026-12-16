import { route } from "@/server/api";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { probeAll } from "@/server/domains/network";
import { verifyAuditChain } from "@/server/audit";
import { env } from "@/server/config";

/**
 * Platform administration overview — gated by User.platformRole, never by
 * organization role. Returns health probes (full detail, admin-only),
 * entity counts, unmatched reconciliation, and the global audit-chain verdict.
 */
export const GET = route(async (ctx) => {
  if (ctx.actor.type !== "USER") {
    throw new AppError("FORBIDDEN", "Platform administration requires a human platform admin");
  }
  const user = await prisma.user.findUnique({ where: { id: ctx.actor.id }, select: { platformRole: true } });
  if (!user || user.platformRole !== "ADMIN") {
    throw new AppError("FORBIDDEN", "Platform administration requires platformRole=ADMIN");
  }

  const [probes, counts, instructionsByStatus, unmatched] = await Promise.all([
    probeAll(),
    Promise.all([
      prisma.user.count(),
      prisma.organization.count(),
      prisma.agreement.count(),
      prisma.paymentInstruction.count(),
      prisma.dispute.count({ where: { status: { in: ["OPEN", "UNDER_REVIEW"] } } }),
    ]).then(([users, organizations, agreements, instructions, openDisputes]) => ({
      users, organizations, agreements, instructions, openDisputes,
    })),
    prisma.paymentInstruction.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.reconciliationEntry.findMany({
      where: { status: { not: "MATCHED" } },
      orderBy: { observedAt: "desc" },
      take: 50,
      select: { id: true, orgId: true, txHash: true, agreementId: true, direction: true, amountMinor: true, status: true, note: true, observedAt: true },
    }),
  ]);

  const auditChain = await verifyAuditChain();

  const configPresence = Object.fromEntries(
    [
      "SETTLEMENT_EXECUTOR", "SOROBAN_ESCROW_CONTRACT_ID", "SOROBAN_AGREEMENT_REGISTRY_ID",
      "SOROBAN_POLICY_CONTRACT_ID", "SOROBAN_CONTROLLER_CONTRACT_ID", "SOROBAN_FEE_ROUTER_CONTRACT_ID",
      "SOROBAN_EVIDENCE_REGISTRY_ID", "PLATFORM_TREASURY_ADDRESS", "REDIS_URL", "NATS_URL",
      "TEMPORAL_ADDRESS", "ORACLE_URL", "ERP_URL", "LOGISTICS_URL", "OTEL_EXPORTER_OTLP_ENDPOINT", "SENTRY_DSN",
    ].map((k) => [k, !!(env as unknown as Record<string, unknown>)[k]])
  );

  return {
    probes,
    counts,
    instructionsByStatus: Object.fromEntries(instructionsByStatus.map((g) => [g.status, g._count._all])),
    unmatched,
    auditChain,
    configPresence,
    network: env.STELLAR_NETWORK,
    executor: env.SETTLEMENT_EXECUTOR,
  };
}, { permission: "org.read", rateLimit: { limit: 30, windowMs: 60000 } });
