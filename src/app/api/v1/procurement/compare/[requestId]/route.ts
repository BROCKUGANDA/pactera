import { route } from "@/server/api";
import { compareQuotes } from "@/server/domains/procurement";

export const GET = route(async (ctx) => {
  return compareQuotes(ctx.params.requestId, ctx.orgId);
}, { permission: "quote.evaluate" });
