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
import { AppError } from "@/server/errors";
import { hasPermission, type Permission } from "@/server/rbac";
import { z } from "zod";

const ACTION_PERMISSIONS: Record<string, Permission> = {
  create_request: "procurement.write",
  submit_quote: "quote.submit",
  award: "procurement.write",
  decide_quote: "quote.evaluate",
  clone_request: "procurement.write",
  cancel_request: "procurement.write",
};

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
  const needed = ACTION_PERMISSIONS[input.action];
  if (!needed || !hasPermission(ctx.role, needed)) {
    throw new AppError("FORBIDDEN", `Role ${ctx.role} lacks permission ${needed ?? "unknown action"}`);
  }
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
}, { rateLimit: { limit: 60, windowMs: 60000 } });
