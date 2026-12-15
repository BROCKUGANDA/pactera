import { route } from "@/server/api";
import {
  createProcurementRequest,
  submitQuote,
  compareQuotes,
  awardQuote,
  listRequestsForOrg,
  listOpenRequestsForSupplier,
  ProcurementRequestSchema,
  QuoteSchema,
} from "@/server/domains/procurement";
import { z } from "zod";

export const GET = route(async (ctx) => {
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
  return awardQuote(input.quoteId, ctx.actor, ctx.ip);
}, { permission: "procurement.write", rateLimit: { limit: 60, windowMs: 60000 } });
