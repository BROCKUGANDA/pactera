import { route } from "@/server/api";
import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { hasPermission, type Permission } from "@/server/rbac";

const ENTITY_PERMISSIONS: Record<Entity, Permission> = {
  agreements: "agreement.read",
  obligations: "agreement.read",
  instructions: "settlement.read",
  ledger: "treasury.read",
  receipts: "settlement.read",
  audit: "audit.read",
  agents: "agent.read",
  quotes: "procurement.read",
  scheduled: "treasury.read",
};

// CSV export — real data out of the workspace, scoped to the active tenant.
// Amounts are exported in minor units (stroops) so spreadsheets never round.
function csv(rows: (string | number | null)[][]): string {
  return rows
    .map((r) =>
      r
        .map((cell) => {
          let s = cell === null || cell === undefined ? "" : String(cell);
          // Spreadsheet formula-injection neutralization for attacker-controlled text.
          if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
          return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
        })
        .join(",")
    )
    .join("\n");
}

const EXPORT_CAP = 5000;

function response(name: string, body: string) {
  // Header + capped data rows: > EXPORT_CAP lines means the cap was hit.
  const truncated = body.split("\n").length > EXPORT_CAP;
  const headers: Record<string, string> = {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="pacterra-${name}-${new Date().toISOString().slice(0, 10)}.csv"`,
    "Cache-Control": "no-store",
  };
  if (truncated) headers["X-Export-Truncated"] = "true";
  return new NextResponse(body, { headers });
}

const ENTITIES = ["agreements", "obligations", "instructions", "receipts", "audit", "agents", "quotes", "scheduled", "ledger"] as const;
type Entity = (typeof ENTITIES)[number];

export const GET = route(async (ctx) => {
  const entity = ctx.params.entity as Entity;
  if (!ENTITIES.includes(entity)) throw new AppError("NOT_FOUND", `Unknown export entity: ${ctx.params.entity}`);
  const needed = ENTITY_PERMISSIONS[entity];
  if (!hasPermission(ctx.role, needed)) {
    throw new AppError("FORBIDDEN", `Role ${ctx.role} lacks permission ${needed} for export ${entity}`);
  }
  const orgId = ctx.orgId;

  switch (entity) {
    case "agreements": {
      const rows = await prisma.agreement.findMany({
        where: { orgId },
        select: { reference: true, title: true, status: true, currency: true, totalMinor: true, revision: true, executor: true, createdAt: true, expiryAt: true, buyerOrg: { select: { name: true } }, supplierOrg: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return response(entity, csv([
        ["reference", "title", "status", "currency", "total_minor", "revision", "executor", "buyer", "supplier", "created_at", "expiry_at"],
        ...rows.map((a) => [a.reference, a.title, a.status, a.currency, a.totalMinor, a.revision, a.executor, a.buyerOrg.name, a.supplierOrg.name, a.createdAt.toISOString(), a.expiryAt?.toISOString() ?? ""]),
      ]));
    }
    case "obligations": {
      const rows = await prisma.obligation.findMany({
        where: { agreement: { orgId } },
        select: { key: true, title: true, kind: true, status: true, allocationMinor: true, releasedMinor: true, dueAt: true, agreement: { select: { reference: true } } },
        orderBy: [{ agreement: { createdAt: "desc" } }, { ordinal: "asc" }],
        take: EXPORT_CAP,
      });
      return response(entity, csv([
        ["agreement", "key", "title", "kind", "status", "allocation_minor", "released_minor", "due_at"],
        ...rows.map((o) => [o.agreement.reference, o.key, o.title, o.kind, o.status, o.allocationMinor, o.releasedMinor, o.dueAt?.toISOString() ?? ""]),
      ]));
    }
    case "instructions":
    case "ledger": {
      const rows = await prisma.paymentInstruction.findMany({
        where: { orgId },
        select: { id: true, direction: true, status: true, amountMinor: true, assetCode: true, txHash: true, ledger: true, idempotencyKey: true, createdAt: true, confirmedAt: true, agreement: { select: { reference: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return response(entity === "ledger" ? "ledger" : entity, csv([
        ["agreement", "id", "direction", "status", "amount_minor", "asset", "tx_hash", "ledger_seq", "idempotency_key", "created_at", "confirmed_at"],
        ...rows.map((i) => [i.agreement.reference, i.id, i.direction, i.status, i.amountMinor, i.assetCode, i.txHash, i.ledger ?? "", i.idempotencyKey, i.createdAt.toISOString(), i.confirmedAt?.toISOString() ?? ""]),
      ]));
    }
    case "receipts": {
      const rows = await prisma.settlementReceipt.findMany({
        where: { instruction: { orgId } },
        select: { txHash: true, ledger: true, amountMinor: true, assetCode: true, fromAddress: true, toAddress: true, memo: true, feeMinor: true, issuedAt: true, instruction: { select: { agreement: { select: { reference: true } } } } },
        orderBy: { issuedAt: "desc" },
      });
      return response(entity, csv([
        ["agreement", "tx_hash", "ledger", "amount_minor", "asset", "from", "to", "memo", "fee_minor", "issued_at"],
        ...rows.map((r) => [r.instruction.agreement.reference, r.txHash, r.ledger, r.amountMinor, r.assetCode, r.fromAddress, r.toAddress, r.memo, r.feeMinor, r.issuedAt.toISOString()]),
      ]));
    }
    case "audit": {
      const rows = await prisma.auditLog.findMany({
        where: { orgId },
        select: { seq: true, actorType: true, actorId: true, action: true, resourceType: true, resourceId: true, ip: true, hash: true, createdAt: true },
        orderBy: { seq: "desc" },
        take: 5000,
      });
      return response(entity, csv([
        ["seq", "actor_type", "actor_id", "action", "resource_type", "resource_id", "ip", "hash", "created_at"],
        ...rows.map((a) => [a.seq, a.actorType, a.actorId, a.action, a.resourceType, a.resourceId, a.ip, a.hash, a.createdAt.toISOString()]),
      ]));
    }
    case "agents": {
      const rows = await prisma.agent.findMany({
        where: { orgId },
        select: { name: true, kind: true, status: true, publicKey: true, createdAt: true, policy: { select: { maxTxAmountMinor: true, dailyBudgetMinor: true, monthlyBudgetMinor: true, requiresHumanApproval: true, version: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return response(entity, csv([
        ["name", "kind", "status", "public_key", "max_tx_minor", "daily_budget_minor", "monthly_budget_minor", "human_approval", "policy_version", "created_at"],
        ...rows.map((a) => [a.name, a.kind, a.status, a.publicKey, a.policy?.maxTxAmountMinor ?? "", a.policy?.dailyBudgetMinor ?? "", a.policy?.monthlyBudgetMinor ?? "", String(a.policy?.requiresHumanApproval ?? ""), String(a.policy?.version ?? ""), a.createdAt.toISOString()]),
      ]));
    }
    case "quotes": {
      const rows = await prisma.quote.findMany({
        where: { request: { orgId } },
        select: { amountMinor: true, currency: true, leadTimeDays: true, status: true, createdAt: true, request: { select: { reference: true, title: true, category: true } }, supplierOrg: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_CAP,
      });
      return response(entity, csv([
        ["request", "title", "category", "supplier", "amount_minor", "currency", "lead_time_days", "status", "created_at"],
        ...rows.map((q) => [q.request.reference, q.request.title, q.request.category, q.supplierOrg.name, q.amountMinor, q.currency, q.leadTimeDays, q.status, q.createdAt.toISOString()]),
      ]));
    }
    case "scheduled": {
      const rows = await prisma.scheduledPayment.findMany({
        where: { orgId },
        select: { label: true, amountMinor: true, assetCode: true, dueAt: true, status: true, createdAt: true },
        orderBy: { dueAt: "asc" },
        take: EXPORT_CAP,
      });
      return response(entity, csv([
        ["label", "amount_minor", "asset", "due_at", "status", "created_at"],
        ...rows.map((s) => [s.label, s.amountMinor, s.assetCode, s.dueAt.toISOString(), s.status, s.createdAt.toISOString()]),
      ]));
    }
  }
}, { rateLimit: { limit: 30, windowMs: 60000 } });
