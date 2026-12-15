import { route } from "@/server/api";
import { treasuryBalances, provisionTreasury, cashForecast, reconciliationSummary } from "@/server/domains/treasury";
import { prisma } from "@/server/db";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const url = new URL(ctx.req.url);
  const view = url.searchParams.get("view");
  if (view === "forecast") {
    const days = Math.min(90, Math.max(7, Number(url.searchParams.get("days") ?? 30)));
    return cashForecast(ctx.orgId, days);
  }
  if (view === "reconciliation") {
    return reconciliationSummary(ctx.orgId);
  }
  if (view === "scheduled") {
    return { scheduled: await prisma.scheduledPayment.findMany({ where: { orgId: ctx.orgId }, orderBy: { dueAt: "asc" } }) };
  }
  const balances = await treasuryBalances(ctx.orgId);
  const escrows = await prisma.escrowAccount.findMany({
    where: { agreement: { OR: [{ orgId: ctx.orgId }, { buyerOrgId: ctx.orgId }, { supplierOrgId: ctx.orgId }] } },
    include: { agreement: { select: { reference: true, status: true } } },
  });
  return { ...balances, escrows };
}, { permission: "treasury.read" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.object({ action: z.literal("provision"), label: z.string().min(1).max(100).default("Operations treasury") })
  );
  return provisionTreasury(ctx.orgId, input.label, ctx.actor, ctx.ip);
}, { permission: "treasury.admin", rateLimit: { limit: 10, windowMs: 60000 } });
