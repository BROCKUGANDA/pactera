import { route } from "@/server/api";
import { prisma } from "@/server/db";
import { updateAgentPolicy, revokeAgent, evaluateAgentPolicy, recordExecution } from "@/server/domains/agents";
import { AgentPolicySchema } from "@/server/domains/agents";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const agent = await prisma.agent.findUnique({
    where: { id: ctx.params.id },
    include: { policy: true, executions: { orderBy: { createdAt: "desc" }, take: 50 }, spend: true },
  });
  if (!agent) throw new AppError("NOT_FOUND", "Agent not found");
  if (agent.orgId !== ctx.orgId) throw new AppError("TENANT_ISOLATION", "Agent belongs to another workspace");
  return agent;
}, { permission: "agent.read" });

export const PATCH = route(async (ctx) => {
  const input = await ctx.body(AgentPolicySchema);
  return updateAgentPolicy(ctx.params.id, input, ctx.actor, ctx.ip);
}, { permission: "agent.admin" });

export const DELETE = route(async (ctx) => {
  return revokeAgent(ctx.params.id, ctx.actor, ctx.ip);
}, { permission: "agent.admin" });

/** Suspend or resume an agent — the kill-switch short of full revocation. */
export const PUT = route(async (ctx) => {
  const input = await ctx.body(z.object({ action: z.enum(["suspend", "resume"]) }));
  const agent = await prisma.agent.findUnique({ where: { id: ctx.params.id } });
  if (!agent) throw new AppError("NOT_FOUND", "Agent not found");
  if (agent.orgId !== ctx.orgId) throw new AppError("TENANT_ISOLATION", "Agent belongs to another workspace");
  if (agent.status === "REVOKED") throw new AppError("STATE_TRANSITION_INVALID", "Revoked agents cannot be resumed — register a new agent");
  const status = input.action === "suspend" ? "SUSPENDED" : "ACTIVE";
  const updated = await prisma.agent.update({ where: { id: ctx.params.id }, data: { status } });
  await audit({
    orgId: ctx.orgId, actor: ctx.actor, action: `agent.${input.action}`,
    resourceType: "agent", resourceId: ctx.params.id,
    before: { status: agent.status }, after: { status },
    ip: ctx.ip,
  });
  return { id: updated.id, status: updated.status };
}, { permission: "agent.admin", rateLimit: { limit: 30, windowMs: 60000 } });

/** Policy simulation endpoint — evaluates an attempted action WITHOUT executing it. */
export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.object({
      operation: z.string().min(1).max(80),
      amountMinor: z.string().regex(/^\d+$/).optional(),
      assetCode: z.string().max(12).optional(),
      recipient: z.string().max(80).optional(),
    })
  );
  const agent = await prisma.agent.findUnique({ where: { id: ctx.params.id } });
  if (!agent) throw new AppError("NOT_FOUND", "Agent not found");
  if (agent.orgId !== ctx.orgId) throw new AppError("TENANT_ISOLATION", "Agent belongs to another workspace");
  const decision = await evaluateAgentPolicy(ctx.params.id, input);
  await recordExecution(ctx.params.id, {
    tool: `policy.simulate:${input.operation}`,
    input: input as unknown as Record<string, unknown>,
    output: { decision } as unknown as Record<string, unknown>,
    decision,
    status: decision.allowed ? "OK" : "BLOCKED_BY_POLICY",
  });
  return decision;
}, { permission: "agent.read" });
