import { route } from "@/server/api";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { AppError } from "@/server/errors";
import { roleSatisfies } from "@/server/rbac";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const approvals = await prisma.approval.findMany({
    where: { orgId: ctx.orgId },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { decidedBy: { include: { user: { select: { name: true } } } } },
  });
  return { approvals };
}, { permission: "settlement.read" });

/** Decide an approval — USER actors whose role satisfies the approval's requiredRole. Agent/API-key actors never decide. */
export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.object({
      approvalId: z.string(),
      decision: z.enum(["APPROVED", "REJECTED"]),
      note: z.string().max(500).default(""),
    })
  );
  if (ctx.actor.type !== "USER") {
    throw new AppError("FORBIDDEN", "Only human users may decide approvals");
  }
  const approval = await prisma.approval.findUnique({ where: { id: input.approvalId } });
  if (!approval) throw new AppError("NOT_FOUND", "Approval not found");
  if (approval.orgId !== ctx.orgId) throw new AppError("TENANT_ISOLATION", "Approval belongs to another workspace");
  if (approval.status !== "PENDING") throw new AppError("CONFLICT", `Approval already ${approval.status}`);
  if (!roleSatisfies(ctx.role, approval.requiredRole)) {
    throw new AppError("FORBIDDEN", `This approval requires role ${approval.requiredRole} or above`);
  }

  const membership = await prisma.membership.findUnique({
    where: { userId_orgId: { userId: ctx.actor.id, orgId: ctx.orgId } },
  });
  const updated = await prisma.approval.update({
    where: { id: input.approvalId },
    data: {
      status: input.decision,
      decidedById: membership?.id ?? undefined,
      decidedAt: new Date(),
      summary: `${approval.summary}${input.note ? ` — ${input.note}` : ""}`,
    },
  });
  await audit({
    orgId: ctx.orgId, actor: ctx.actor, action: `approval.${input.decision.toLowerCase()}`,
    resourceType: "approval", resourceId: input.approvalId,
    before: { status: approval.status }, after: { status: input.decision, note: input.note }, ip: ctx.ip,
  });
  return { approval: updated };
}, { permission: "settlement.approve", rateLimit: { limit: 60, windowMs: 60000 } });
