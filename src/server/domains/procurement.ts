// ─────────────────────────────────────────────────────────────────────────────
// Commerce domain — procurement requests, quotations, comparison, orders.
// Intent-to-Settlement entry point: a buyer request becomes an agreement.
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { emitEvent, EVENT_TOPICS } from "@/server/events";
import type { Actor } from "@/server/rbac";
import { z } from "zod";
import { cmpMinor, formatMinor, fromMinor } from "@/lib/money";
import { randomToken } from "@/server/crypto";
import { formatXlmMinor, notifyOrgAdmins } from "@/server/email/dispatch";

export const ProcurementRequestSchema = z.object({
  title: z.string().min(3).max(200),
  description: z.string().max(6000).default(""),
  category: z.string().min(1).max(80),
  quantity: z.number().int().min(1).max(1_000_000),
  unit: z.string().default("units"),
  budgetMinor: z.string().regex(/^\d+$/),
  currency: z.string().default("XLM"),
  deadlineAt: z.string().datetime().nullable().optional(),
  inviteSupplierOrgIds: z.array(z.string()).default([]),
});
export type ProcurementRequestInput = z.infer<typeof ProcurementRequestSchema>;

export const QuoteSchema = z.object({
  requestId: z.string(),
  amountMinor: z.string().regex(/^\d+$/),
  currency: z.string().default("XLM"),
  leadTimeDays: z.number().int().min(1).max(365),
  terms: z.string().max(4000).default(""),
  validUntil: z.string().datetime().nullable().optional(),
});
export type QuoteInput = z.infer<typeof QuoteSchema>;

export async function createProcurementRequest(input: ProcurementRequestInput, actor: Actor, ip?: string) {
  const reference = `RFQ-${randomToken(3).toUpperCase().replace(/[^A-Z0-9]/g, "X").slice(0, 4)}-${String(Date.now()).slice(-4)}`;
  const request = await prisma.procurementRequest.create({
    data: {
      orgId: actor.orgId,
      reference,
      title: input.title,
      description: input.description,
      category: input.category,
      quantity: input.quantity,
      unit: input.unit,
      budgetMinor: input.budgetMinor,
      currency: input.currency,
      status: "OPEN",
      deadlineAt: input.deadlineAt ? new Date(input.deadlineAt) : null,
      createdById: actor.id,
    },
  });
  await audit({
    orgId: actor.orgId, actor, action: "procurement.request_created",
    resourceType: "procurement_request", resourceId: request.id,
    after: { reference, title: input.title, budgetMinor: input.budgetMinor },
    ip,
  });
  await emitEvent({
    topic: "procurement.request_created", orgId: actor.orgId,
    aggregateType: "procurement_request", aggregateId: request.id,
    payload: { reference, invites: input.inviteSupplierOrgIds },
  });
  return request;
}

export async function submitQuote(input: QuoteInput, actor: Actor, ip?: string) {
  const request = await prisma.procurementRequest.findUnique({ where: { id: input.requestId } });
  if (!request) throw new AppError("NOT_FOUND", "Procurement request not found");
  if (request.status !== "OPEN") throw new AppError("STATE_TRANSITION_INVALID", `Request is ${request.status} — quotes closed`);
  if (cmpMinor(input.amountMinor, "0") <= 0) throw new AppError("VALIDATION_ERROR", "Quote amount must be positive");

  const existing = await prisma.quote.findFirst({ where: { requestId: input.requestId, supplierOrgId: actor.orgId } });
  if (existing) {
    const updated = await prisma.quote.update({
      where: { id: existing.id },
      data: {
        amountMinor: input.amountMinor, currency: input.currency, leadTimeDays: input.leadTimeDays,
        terms: input.terms, validUntil: input.validUntil ? new Date(input.validUntil) : null,
      },
    });
    await audit({
      orgId: actor.orgId, actor, action: "procurement.quote_revised",
      resourceType: "quote", resourceId: updated.id,
      before: { amountMinor: existing.amountMinor, leadTimeDays: existing.leadTimeDays },
      after: { amountMinor: updated.amountMinor, leadTimeDays: updated.leadTimeDays },
      ip,
    });
    return updated;
  }
  const quote = await prisma.quote.create({
    data: {
      requestId: request.id,
      supplierOrgId: actor.orgId,
      amountMinor: input.amountMinor,
      currency: input.currency,
      leadTimeDays: input.leadTimeDays,
      terms: input.terms,
      validUntil: input.validUntil ? new Date(input.validUntil) : null,
    },
  });
  await audit({
    orgId: actor.orgId, actor, action: "procurement.quote_submitted",
    resourceType: "quote", resourceId: quote.id,
    after: { request: request.reference, amountMinor: input.amountMinor },
    ip,
  });
  void (async () => {
    const supplier = await prisma.organization.findUnique({ where: { id: actor.orgId }, select: { name: true } });
    await notifyOrgAdmins(request.orgId, "procurement.quote_submitted", {
      requestTitle: request.title,
      supplierName: supplier?.name ?? "A supplier",
      amount: formatXlmMinor(input.amountMinor),
    });
  })();
  return quote;
}

export interface QuoteComparison {
  quotes: {
    id: string; supplierOrgId: string; supplierName: string; amountMinor: string; amountDisplay: string;
    leadTimeDays: number; terms: string; withinBudget: boolean; score: number; status: string;
  }[];
  budgetMinor: string; budgetDisplay: string;
  methodology: string;
}

/**
 * Comparative analysis with disclosed methodology. Score = 0.6 × price
 * affordability + 0.4 × lead-time efficiency, both normalized to the best
 * candidate. Scores are advisory only — the buyer decides.
 */
export async function compareQuotes(requestId: string, orgId: string): Promise<QuoteComparison> {
  const request = await prisma.procurementRequest.findUnique({
    where: { id: requestId },
    include: { quotes: true },
  });
  if (!request) throw new AppError("NOT_FOUND", "Procurement request not found");
  if (request.orgId !== orgId) throw new AppError("TENANT_ISOLATION", "Request belongs to another workspace");

  const supplierIds = [...new Set(request.quotes.map((q) => q.supplierOrgId))];
  const suppliers = await prisma.organization.findMany({ where: { id: { in: supplierIds } }, select: { id: true, name: true } });
  const nameOf = (id: string) => suppliers.find((s) => s.id === id)?.name ?? "Unknown supplier";

  const amounts = request.quotes.map((q) => BigInt(q.amountMinor));
  const leads = request.quotes.map((q) => q.leadTimeDays);
  const minAmount = amounts.length ? amounts.reduce((a, b) => (a < b ? a : b)) : 0n;
  const minLead = leads.length ? Math.min(...leads) : 1;

  const quotes = request.quotes
    .map((q) => {
      const priceFactor = minAmount === 0n ? 1 : Number(minAmount) / Math.max(1, Number(BigInt(q.amountMinor)));
      const leadFactor = minLead === 0 ? 1 : minLead / Math.max(1, q.leadTimeDays);
      const score = Math.round((0.6 * priceFactor + 0.4 * leadFactor) * 100);
      return {
        id: q.id,
        supplierOrgId: q.supplierOrgId,
        supplierName: nameOf(q.supplierOrgId),
        amountMinor: q.amountMinor,
        amountDisplay: `${formatMinor(q.amountMinor, q.currency)} ${q.currency}`,
        leadTimeDays: q.leadTimeDays,
        terms: q.terms,
        withinBudget: cmpMinor(q.amountMinor, request.budgetMinor) <= 0,
        score,
        status: q.status,
      };
    })
    .sort((a, b) => b.score - a.score);

  return {
    quotes,
    budgetMinor: request.budgetMinor,
    budgetDisplay: `${formatMinor(request.budgetMinor, request.currency)} ${request.currency}`,
    methodology:
      "Score = 0.6 × price affordability (best price ÷ quote) + 0.4 × lead-time efficiency (best lead time ÷ quote), scaled 0–100. Advisory only; the buying organization makes the award decision.",
  };
}

export async function awardQuote(quoteId: string, actor: Actor, ip?: string): Promise<{ purchaseOrderId: string; reference: string }> {
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { request: true } });
  if (!quote) throw new AppError("NOT_FOUND", "Quote not found");
  const request = quote.request;
  if (request.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Request belongs to another workspace");
  if (request.status === "AWARDED") throw new AppError("CONFLICT", "Request already awarded");

  const reference = `PO-${randomToken(3).toUpperCase().replace(/[^A-Z0-9]/g, "X").slice(0, 4)}-${String(Date.now()).slice(-4)}`;
  const po = await prisma.purchaseOrder.create({
    data: {
      orgId: actor.orgId,
      reference,
      requestId: request.id,
      quoteId: quote.id,
      buyerOrgId: actor.orgId,
      supplierOrgId: quote.supplierOrgId,
      totalMinor: quote.amountMinor,
      currency: quote.currency,
      status: "ISSUED",
    },
  });
  await prisma.quote.update({ where: { id: quote.id }, data: { status: "ACCEPTED" } });
  await prisma.procurementRequest.update({ where: { id: request.id }, data: { status: "AWARDED" } });
  await prisma.quote.updateMany({ where: { requestId: request.id, id: { not: quote.id } }, data: { status: "REJECTED" } });
  await audit({
    orgId: actor.orgId, actor, action: "procurement.awarded",
    resourceType: "purchase_order", resourceId: po.id,
    after: { reference, quoteId, supplierOrgId: quote.supplierOrgId, totalMinor: quote.amountMinor },
    ip,
  });
  void (async () => {
    const buyer = await prisma.organization.findUnique({ where: { id: actor.orgId }, select: { name: true } });
    await notifyOrgAdmins(quote.supplierOrgId, "procurement.po_awarded", {
      reference,
      requestTitle: request.title,
      buyerName: buyer?.name ?? "The buyer",
      amount: formatXlmMinor(quote.amountMinor),
    });
  })();
  return { purchaseOrderId: po.id, reference };
}

export async function listSuppliersPublic(category?: string) {
  const profiles = await prisma.supplierProfile.findMany({
    include: { org: { select: { id: true, name: true, slug: true, kind: true, country: true } } },
    where: category ? { categories: { contains: category } } : undefined,
    take: 100,
  });
  return profiles;
}

export async function listRequestsForOrg(orgId: string) {
  return prisma.procurementRequest.findMany({
    where: { orgId },
    include: { quotes: { include: { supplierOrg: { select: { name: true } } } } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
}

export async function listOpenRequestsForSupplier(orgId: string) {
  const supplier = await prisma.supplierProfile.findUnique({ where: { orgId } });
  const categories = supplier ? (JSON.parse(supplier.categories || "[]") as string[]) : [];
  const all = await prisma.procurementRequest.findMany({
    where: { status: "OPEN" },
    include: { quotes: { where: { supplierOrgId: orgId } } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  // Suppliers see all open requests (marketplace discovery) but only their own quotes.
  return all.map((r) => ({ ...r, quoted: r.quotes.length > 0, categoryMatch: categories.includes(r.category) }));
}

export { fromMinor };

// ── Extended commerce operations ─────────────────────────────────────────────

/** Shortlist or reject a quote before awarding. Decisions are audited. */
export async function decideQuote(quoteId: string, decision: "SHORTLISTED" | "REJECTED", actor: Actor, ip?: string) {
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { request: true } });
  if (!quote) throw new AppError("NOT_FOUND", "Quote not found");
  if (quote.request.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Request belongs to another workspace");
  if (quote.request.status !== "OPEN") throw new AppError("STATE_TRANSITION_INVALID", `Request is ${quote.request.status} — quote decisions closed`);
  if (quote.status === "ACCEPTED") throw new AppError("CONFLICT", "Quote already accepted");
  const updated = await prisma.quote.update({ where: { id: quoteId }, data: { status: decision } });
  await audit({
    orgId: actor.orgId, actor, action: `procurement.quote_${decision.toLowerCase()}`,
    resourceType: "quote", resourceId: quoteId,
    after: { status: decision, requestId: quote.requestId },
    ip,
  });
  return updated;
}

/** Clone an RFQ into a fresh OPEN draft — reuses scope, budget and category. */
export async function cloneRequest(requestId: string, actor: Actor, ip?: string) {
  const src = await prisma.procurementRequest.findUnique({ where: { id: requestId } });
  if (!src) throw new AppError("NOT_FOUND", "Procurement request not found");
  if (src.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Request belongs to another workspace");
  const reference = `RFQ-${randomToken(3).toUpperCase().replace(/[^A-Z0-9]/g, "X").slice(0, 4)}-${String(Date.now()).slice(-4)}`;
  const copy = await prisma.procurementRequest.create({
    data: {
      orgId: actor.orgId,
      reference,
      title: `${src.title} (copy)`,
      description: src.description,
      category: src.category,
      quantity: src.quantity,
      unit: src.unit,
      budgetMinor: src.budgetMinor,
      currency: src.currency,
      status: "OPEN",
      deadlineAt: src.deadlineAt ? new Date(Date.now() + 14 * 86_400_000) : null,
      createdById: actor.id,
    },
  });
  await audit({
    orgId: actor.orgId, actor, action: "procurement.request_cloned",
    resourceType: "procurement_request", resourceId: copy.id,
    after: { reference, clonedFrom: src.reference },
    ip,
  });
  return copy;
}

/** Cancel an open RFQ. Only the owning workspace, only while OPEN. */
export async function cancelRequest(requestId: string, actor: Actor, ip?: string) {
  const src = await prisma.procurementRequest.findUnique({ where: { id: requestId } });
  if (!src) throw new AppError("NOT_FOUND", "Procurement request not found");
  if (src.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Request belongs to another workspace");
  if (src.status !== "OPEN") throw new AppError("STATE_TRANSITION_INVALID", `Only OPEN requests can be cancelled (request is ${src.status})`);
  await prisma.procurementRequest.update({ where: { id: requestId }, data: { status: "CANCELLED" } });
  await prisma.quote.updateMany({ where: { requestId }, data: { status: "REJECTED" } });
  await audit({
    orgId: actor.orgId, actor, action: "procurement.request_cancelled",
    resourceType: "procurement_request", resourceId: requestId,
    before: { status: "OPEN" }, after: { status: "CANCELLED" },
    ip,
  });
  await emitEvent({
    topic: "procurement.request_cancelled", orgId: actor.orgId,
    aggregateType: "procurement_request", aggregateId: requestId,
    payload: { reference: src.reference },
  });
  return { status: "CANCELLED" };
}

/** Procurement pipeline statistics — real counts from the workspace. */
export async function procurementStats(orgId: string) {
  const [open, awarded, evaluation, quotesAwaiting] = await Promise.all([
    prisma.procurementRequest.count({ where: { orgId, status: "OPEN" } }),
    prisma.procurementRequest.count({ where: { orgId, status: "AWARDED" } }),
    prisma.procurementRequest.count({ where: { orgId, status: "EVALUATION" } }),
    prisma.quote.count({ where: { request: { orgId }, status: "SUBMITTED" } }),
  ]);
  return { open, evaluation, awarded, quotesAwaiting };
}
