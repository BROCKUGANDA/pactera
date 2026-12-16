import { route } from "@/server/api";
import { treasuryBalances, provisionTreasury, cashForecast, reconciliationSummary, schedulePayment, ScheduledPaymentSchema } from "@/server/domains/treasury";
import { fetchOraclePrice } from "@/server/domains/network";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { AppError } from "@/server/errors";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const url = new URL(ctx.req.url);
  const view = url.searchParams.get("view");
  if (view === "forecast") {
    const days = Math.min(90, Math.max(7, Number(url.searchParams.get("days") ?? 30)));
    const forecast = await cashForecast(ctx.orgId, days);
    return { ...forecast, oracle: await fetchOraclePrice() };
  }
  if (view === "reconciliation") {
    return reconciliationSummary(ctx.orgId);
  }
  if (view === "scheduled") {
    return { scheduled: await prisma.scheduledPayment.findMany({ where: { orgId: ctx.orgId }, orderBy: { dueAt: "asc" } }) };
  }
  if (view === "accounts") {
    const accounts = await prisma.treasuryAccount.findMany({
      where: { orgId: ctx.orgId },
      orderBy: { createdAt: "asc" },
      select: { id: true, address: true, label: true, assetCode: true, kind: true, isPlatformCustodial: true, createdAt: true },
    });
    return { accounts };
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
    z.union([
      z.object({ action: z.literal("provision"), label: z.string().min(1).max(100).default("Operations treasury") }),
      z.object({ action: z.literal("schedule_payment") }).and(ScheduledPaymentSchema),
    ])
  );
  if (input.action === "provision") {
    return provisionTreasury(ctx.orgId, input.label, ctx.actor, ctx.ip);
  }
  const { action: _a, ...rest } = input;
  return schedulePayment(rest, ctx.actor, ctx.ip);
}, { permission: "treasury.admin", rateLimit: { limit: 20, windowMs: 60000 } });

export const DELETE = route(async (ctx) => {
  const url = new URL(ctx.req.url);
  const id = url.searchParams.get("id");
  if (!id) throw new AppError("VALIDATION_ERROR", "Scheduled payment id required");
  const payment = await prisma.scheduledPayment.findUnique({ where: { id } });
  if (!payment) throw new AppError("NOT_FOUND", "Scheduled payment not found");
  if (payment.orgId !== ctx.orgId) throw new AppError("TENANT_ISOLATION", "Scheduled payment belongs to another workspace");
  if (payment.status !== "SCHEDULED") throw new AppError("STATE_TRANSITION_INVALID", `Payment already ${payment.status}`);
  await prisma.scheduledPayment.update({ where: { id }, data: { status: "CANCELLED" } });
  await audit({
    orgId: ctx.orgId, actor: ctx.actor, action: "treasury.payment_cancelled",
    resourceType: "scheduled_payment", resourceId: id,
    after: { label: payment.label, amountMinor: payment.amountMinor },
    ip: ctx.ip,
  });
  return { status: "CANCELLED" };
}, { permission: "treasury.admin", rateLimit: { limit: 30, windowMs: 60000 } });
