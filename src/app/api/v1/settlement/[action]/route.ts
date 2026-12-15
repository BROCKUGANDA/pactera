import { route } from "@/server/api";
import {
  ensureEscrow,
  createFundingInstruction,
  executeFunding,
  authorizeRelease,
  executeRelease,
  executeRefund,
  evaluateReleaseEligibility,
} from "@/server/domains/settlement";
import { reconcileEscrow } from "@/server/stellar/indexer";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const view = new URL(ctx.req.url).searchParams.get("view");
  if (view === "instructions") {
    const instructions = await prisma.paymentInstruction.findMany({
      where: { orgId: ctx.orgId },
      include: { receipt: true, obligation: { select: { key: true, title: true } }, agreement: { select: { reference: true, title: true } } },
      orderBy: { createdAt: "desc" },
      take: 150,
    });
    return { instructions };
  }
  if (view === "receipts") {
    const receipts = await prisma.settlementReceipt.findMany({
      where: { instruction: { orgId: ctx.orgId } },
      include: { instruction: { include: { agreement: { select: { reference: true } }, obligation: { select: { key: true } } } } },
      orderBy: { issuedAt: "desc" },
      take: 100,
    });
    return { receipts };
  }
  const escrows = await prisma.escrowAccount.findMany({
    where: { agreement: { OR: [{ orgId: ctx.orgId }, { buyerOrgId: ctx.orgId }, { supplierOrgId: ctx.orgId }] } },
    include: { agreement: { select: { reference: true, title: true, status: true, supplierOrg: { select: { name: true } }, buyerOrg: { select: { name: true } } } } },
    orderBy: { createdAt: "desc" },
  });
  return { escrows };
}, { permission: "settlement.read" });

export const POST = route(async (ctx) => {
  const action = ctx.params.action;
  switch (action) {
    case "escrow": {
      const { agreementId } = await ctx.body(z.object({ agreementId: z.string() }));
      return ensureEscrow(agreementId, ctx.actor);
    }
    case "fund": {
      const { agreementId, idempotencyKey } = await ctx.body(
        z.object({ agreementId: z.string(), idempotencyKey: z.string().optional() })
      );
      return createFundingInstruction(agreementId, ctx.actor, idempotencyKey);
    }
    case "execute-fund": {
      const { agreementId } = await ctx.body(z.object({ agreementId: z.string() }));
      return executeFunding(agreementId, ctx.actor, ctx.ip);
    }
    case "eligibility": {
      const { obligationId } = await ctx.body(z.object({ obligationId: z.string() }));
      return evaluateReleaseEligibility(obligationId);
    }
    case "authorize-release": {
      const { obligationId } = await ctx.body(z.object({ obligationId: z.string() }));
      return authorizeRelease(obligationId, ctx.actor);
    }
    case "execute-release": {
      const { instructionId } = await ctx.body(z.object({ instructionId: z.string() }));
      return executeRelease(instructionId, ctx.actor, ctx.ip);
    }
    case "refund": {
      const { agreementId, obligationId } = await ctx.body(
        z.object({ agreementId: z.string(), obligationId: z.string().optional() })
      );
      return executeRefund(agreementId, ctx.actor, { obligationId });
    }
    case "reconcile": {
      const { escrowAddress, agreementId } = await ctx.body(
        z.object({ escrowAddress: z.string().startsWith("G"), agreementId: z.string() })
      );
      const agreement = await prisma.agreement.findUnique({ where: { id: agreementId } });
      if (!agreement) throw new AppError("NOT_FOUND", "Agreement not found");
      if (![agreement.orgId, agreement.buyerOrgId, agreement.supplierOrgId].includes(ctx.orgId)) {
        throw new AppError("TENANT_ISOLATION", "Agreement belongs to another workspace");
      }
      return reconcileEscrow(escrowAddress, ctx.orgId, agreementId);
    }
    default:
      throw new AppError("NOT_FOUND", `Unknown settlement action ${action}`);
  }
}, { permission: "settlement.fund", rateLimit: { limit: 30, windowMs: 60000 } });
