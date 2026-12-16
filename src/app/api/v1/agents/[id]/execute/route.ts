import { route } from "@/server/api";
import { executeAgentCall } from "@/server/domains/agents";
import { z } from "zod";

/**
 * Human-triggered paid-API purchase for an agent (policy-gated in the domain
 * layer). Requires agent.admin; API-key/agent actors are rejected by the
 * domain's USER-actor check.
 */
export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.object({
      kind: z.enum(["x402", "mpp-charge"]),
      ref: z.string().max(200).default(""),
    })
  );
  return executeAgentCall(ctx.params.id, input, ctx.actor, ctx.ip);
}, { permission: "agent.admin", rateLimit: { limit: 30, windowMs: 60000 } });
