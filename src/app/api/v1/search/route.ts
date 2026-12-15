import { route } from "@/server/api";
import { globalSearch } from "@/server/domains/search";

export const GET = route(async (ctx) => {
  const q = new URL(ctx.req.url).searchParams.get("q") ?? "";
  return globalSearch(ctx.orgId, q);
}, { permission: "procurement.read", rateLimit: { limit: 120, windowMs: 60000 } });
