import { route } from "@/server/api";
import { z } from "zod";
import { registerAgent, listAgentsForOrg, listExecutionsForOrg, DEFAULT_AGENT_OPERATIONS } from "@/server/domains/agents";
import { AgentPolicySchema } from "@/server/domains/agents";
import { AGENT_KINDS } from "@/server/domains/agents";

export const GET = route(async (ctx) => {
  const view = new URL(ctx.req.url).searchParams.get("view");
  if (view === "executions") {
    return { executions: await listExecutionsForOrg(ctx.orgId) };
  }
  return { agents: await listAgentsForOrg(ctx.orgId), defaultOperations: DEFAULT_AGENT_OPERATIONS };
}, { permission: "agent.read" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.object({
      name: z.string().min(2).max(100),
      kind: z.enum(AGENT_KINDS),
      note: z.string().max(500).default(""),
      policy: AgentPolicySchema,
    })
  );
  const parsed = {
    name: input.name,
    kind: input.kind as Parameters<typeof registerAgent>[0]["kind"],
    note: input.note,
    policy: input.policy as Parameters<typeof registerAgent>[0]["policy"],
  };
  return registerAgent(parsed, ctx.actor, ctx.ip);
}, { permission: "agent.admin", rateLimit: { limit: 20, windowMs: 60000 } });
