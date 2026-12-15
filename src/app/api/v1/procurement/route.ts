import { route } from "@/server/api";
import {
  createProcurementRequest,
  submitQuote,
  compareQuotes,
  awardQuote,
  listRequestsForOrg,
  listOpenRequestsForSupplier,
  decideQuote,
  cloneRequest,
  cancelRequest,
  procurementStats,
  ProcurementRequestSchema,
  QuoteSchema,
} from "@/server/domains/procurement";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const url = new URL(ctx.req.url);
  const view = url.searchParams.get("view");
  if (view === "stats") return procurementStats(ctx.orgId);
  const role = ctx.role;
  if (role === "SUPPLIER") {
    return { requests: await listOpenRequestsForSupplier(ctx.orgId), perspective: "SUPPLIER" };
  }
  return { requests: await listRequestsForOrg(ctx.orgId), perspective: "BUYER" };
}, { permission: "procurement.read" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.union([
      z.object({ action: z.literal("create_request") }).and(ProcurementRequestSchema),
      z.object({ action: z.literal("submit_quote") }).and(QuoteSchema),
      z.object({ action: z.literal("award"), quoteId: z.string() }),
      z.object({ action: z.literal("decide_quote"), quoteId: z.string(), decision: z.enum(["SHORTLISTED", "REJECTED"]) }),
      z.object({ action: z.literal("clone_request"), requestId: z.string() }),
      z.object({ action: z.literal("cancel_request"), requestId: z.string() }),
    ])
  );
  if (input.action === "create_request") {
    const { action: _a, ...rest } = input;
    return createProcurementRequest(rest, ctx.actor, ctx.ip);
  }
  if (input.action === "submit_quote") {
    const { action: _a, ...rest } = input;
    return submitQuote(rest, ctx.actor, ctx.ip);
  }
  if (input.action === "decide_quote") return decideQuote(input.quoteId, input.decision, ctx.actor, ctx.ip);
  if (input.action === "clone_request") return cloneRequest(input.requestId, ctx.actor, ctx.ip);
  if (input.action === "cancel_request") return cancelRequest(input.requestId, ctx.actor, ctx.ip);
  return awardQuote(input.quoteId, ctx.actor, ctx.ip);
}, { permission: "procurement.write", rateLimit: { limit: 60, windowMs: 60000 } });
