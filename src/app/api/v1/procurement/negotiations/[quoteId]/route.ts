import { route } from "@/server/api";
import { listQuoteNegotiations } from "@/server/domains/procurement";

// Negotiation thread for a quotation (both parties only).
export const GET = route(async (ctx) => {
  return { negotiations: await listQuoteNegotiations(ctx.params.quoteId, ctx.orgId) };
}, { rateLimit: { limit: 60, windowMs: 60000 } });
