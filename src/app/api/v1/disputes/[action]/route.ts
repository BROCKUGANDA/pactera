import { route } from "@/server/api";
import { openDispute, assignReviewer, resolveDispute, DisputeSchema } from "@/server/domains/organization";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { hasPermission, type Permission } from "@/server/rbac";
import { z } from "zod";

const ACTION_PERMISSIONS: Record<string, Permission> = {
  open: "dispute.open",
  assign: "dispute.resolve",
  resolve: "dispute.resolve",
};

function assertActionPermission(role: Parameters<typeof hasPermission>[0], action: string) {
  const needed = ACTION_PERMISSIONS[action];
  if (!needed) throw new AppError("NOT_FOUND", `Unknown dispute action ${action}`);
  if (!hasPermission(role, needed)) {
    throw new AppError("FORBIDDEN", `Role ${role} lacks permission ${needed}`);
  }
}

export const GET = route(async (ctx) => {
  const disputes = await prisma.dispute.findMany({
    where: { agreement: { OR: [{ orgId: ctx.orgId }, { buyerOrgId: ctx.orgId }, { supplierOrgId: ctx.orgId }] } },
    include: { agreement: { select: { reference: true, title: true } } },
    orderBy: { openedAt: "desc" },
    take: 100,
  });
  return { disputes };
}, { permission: "agreement.read" });

export const POST = route(async (ctx) => {
  const action = ctx.params.action;
  assertActionPermission(ctx.role, action);
  if (action === "open") {
    const input = await ctx.body(DisputeSchema);
    return openDispute(input, ctx.actor, ctx.ip);
  }
  if (action === "assign") {
    const { disputeId, reviewerMembershipId } = await ctx.body(
      z.object({ disputeId: z.string(), reviewerMembershipId: z.string() })
    );
    return assignReviewer(disputeId, reviewerMembershipId, ctx.actor, ctx.ip);
  }
  if (action === "resolve") {
    const input = await ctx.body(
      z.object({
        disputeId: z.string(),
        outcome: z.enum(["RELEASE", "REFUND", "PARTIAL", "WITHDRAWN"]),
        note: z.string().min(3).max(2000),
      })
    );
    return resolveDispute(input.disputeId, { outcome: input.outcome, note: input.note }, ctx.actor, ctx.ip);
  }
  throw new AppError("NOT_FOUND", `Unknown dispute action ${action}`);
}, { rateLimit: { limit: 30, windowMs: 60000 } });
