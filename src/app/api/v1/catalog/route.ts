import { route } from "@/server/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { AppError } from "@/server/errors";
import { z } from "zod";

// Supplier catalog — the merchandise a supplier org can be quoted against.
// Buyers discover it in the marketplace; RFQ creation can prefill from a SKU.
export const GET = route(async (ctx) => {
  const url = new URL(ctx.req.url);
  const scope = url.searchParams.get("scope") ?? "mine";
  if (scope === "mine") {
    const items = await prisma.catalogItem.findMany({
      where: { supplierOrgId: ctx.orgId },
      orderBy: { sku: "asc" },
      take: 500,
    });
    return { items, scope };
  }
  // Public marketplace scope — active items across verified suppliers.
  const items = await prisma.catalogItem.findMany({
    where: { active: true, org: { suppliers: { verified: true } } },
    include: { org: { select: { id: true, name: true, suppliers: { select: { reliability: true, verified: true, leadTimeDays: true } } } } },
    orderBy: { sku: "asc" },
    take: 60,
  });
  return { items, scope: "market" };
}, { permission: "procurement.read" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.object({
      action: z.literal("create"),
      sku: z.string().min(1).max(40),
      name: z.string().min(1).max(140),
      description: z.string().max(2000).default(""),
      unitPriceMinor: z.string().regex(/^\d+$/),
      currency: z.string().min(2).max(12).default("XLM"),
      leadTimeDays: z.number().int().min(1).max(365).default(30),
    })
  );
  const item = await prisma.catalogItem.create({
    data: {
      supplierOrgId: ctx.orgId,
      sku: input.sku,
      name: input.name,
      description: input.description,
      unitPriceMinor: input.unitPriceMinor,
      currency: input.currency,
      leadTimeDays: input.leadTimeDays,
    },
  });
  await audit({
    orgId: ctx.orgId, actor: ctx.actor, action: "catalog.item_created",
    resourceType: "catalog_item", resourceId: item.id,
    after: { sku: input.sku, name: input.name, unitPriceMinor: input.unitPriceMinor },
    ip: ctx.ip,
  });
  return item;
}, { permission: "procurement.write", rateLimit: { limit: 30, windowMs: 60000 } });

export const PATCH = route(async (ctx) => {
  const input = await ctx.body(z.object({ id: z.string(), active: z.boolean() }));
  const item = await prisma.catalogItem.findUnique({ where: { id: input.id } });
  if (!item) throw new AppError("NOT_FOUND", "Catalog item not found");
  if (item.supplierOrgId !== ctx.orgId) throw new AppError("TENANT_ISOLATION", "Catalog item belongs to another workspace");
  return prisma.catalogItem.update({ where: { id: input.id }, data: { active: input.active } });
}, { permission: "procurement.write" });
