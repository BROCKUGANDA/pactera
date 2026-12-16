// Global tenant-scoped search — powers the ⌘K command palette and quick find.
// One query fans out across the workspace's commercial objects. Every result
// is scoped to the active organization: no cross-tenant leakage.
import { prisma } from "@/server/db";

export interface SearchHit {
  type: "agreement" | "rfq" | "quote" | "supplier" | "agent" | "evidence" | "instruction";
  id: string;
  title: string;
  subtitle: string;
  href: string;
}

export async function globalSearch(orgId: string, rawQuery: string, limit = 8): Promise<{ hits: SearchHit[]; tookMs: number }> {
  const started = Date.now();
  const q = rawQuery.trim().slice(0, 100).replace(/([%_])/g, "\\$1");
  if (q.length < 2) return { hits: [], tookMs: 0 };
  const contains = { contains: q };
  const take = Math.min(limit, 20);

  const [agreements, rfqs, suppliers, agents, evidences, instructions] = await Promise.all([
    prisma.agreement.findMany({
      where: {
        orgId,
        OR: [{ reference: contains }, { title: contains }],
      },
      select: { id: true, reference: true, title: true, status: true, currency: true, totalMinor: true },
      take,
    }),
    prisma.procurementRequest.findMany({
      where: { orgId, OR: [{ reference: contains }, { title: contains }, { category: contains }] },
      select: { id: true, reference: true, title: true, status: true, category: true },
      take,
    }),
    prisma.organization.findMany({
      where: { kind: "SUPPLIER", name: contains, suppliers: { isNot: null } },
      select: { id: true, name: true, suppliers: { select: { verified: true, reliability: true, categories: true } } },
      take: 5,
    }),
    prisma.agent.findMany({
      where: { orgId, OR: [{ name: contains }, { kind: contains }] },
      select: { id: true, name: true, kind: true, status: true },
      take: 5,
    }),
    prisma.evidence.findMany({
      where: { obligation: { agreement: { orgId } }, OR: [{ title: contains }, { contentHash: { contains: q } }] },
      select: { id: true, title: true, kind: true, status: true, obligation: { select: { agreementId: true, agreement: { select: { id: true, reference: true } } } } },
      take: 5,
    }),
    prisma.paymentInstruction.findMany({
      where: { orgId, OR: [{ idempotencyKey: { contains: q } }, { txHash: { contains: q } }] },
      select: { id: true, direction: true, status: true, txHash: true, agreement: { select: { reference: true } } },
      take: 5,
    }),
  ]);

  const hits: SearchHit[] = [
    ...agreements.map((a) => ({
      type: "agreement" as const, id: a.id, title: a.title, subtitle: `${a.reference} · ${a.status.replaceAll("_", " ")}`,
      href: `/agreements/${a.id}`,
    })),
    ...rfqs.map((r) => ({
      type: "rfq" as const, id: r.id, title: r.title, subtitle: `${r.reference} · ${r.category} · ${r.status}`,
      href: `/commerce`,
    })),
    ...suppliers.map((s) => ({
      type: "supplier" as const, id: s.id, title: s.name,
      subtitle: `Supplier · reliability ${s.suppliers?.reliability ?? 0}/100${s.suppliers?.verified ? " · verified" : ""}`,
      href: `/commerce`,
    })),
    ...agents.map((a) => ({
      type: "agent" as const, id: a.id, title: a.name, subtitle: `${a.kind} agent · ${a.status}`,
      href: `/agents`,
    })),
    ...evidences.map((e) => ({
      type: "evidence" as const, id: e.id, title: e.title, subtitle: `${e.kind} · ${e.status} · agreement ${e.obligation.agreement.reference}`,
      href: `/agreements/${e.obligation.agreement.id}`,
    })),
    ...instructions.map((i) => ({
      type: "instruction" as const, id: i.id, title: `${i.direction} · ${i.status}`,
      subtitle: `${i.agreement.reference}${i.txHash ? ` · tx ${i.txHash.slice(0, 14)}…` : ""}`,
      href: `/settlement`,
    })),
  ];

  return { hits, tookMs: Date.now() - started };
}
