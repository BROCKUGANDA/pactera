import { route } from "@/server/api";
import { intelligenceOverview, supplierReliability, anomalyScan, orgActivityTimeline } from "@/server/domains/intelligence";

export const GET = route(async (ctx) => {
  const view = new URL(ctx.req.url).searchParams.get("view");
  if (view === "suppliers") return supplierReliability(ctx.orgId);
  if (view === "anomalies") return anomalyScan(ctx.orgId);
  if (view === "timeline") return { events: await orgActivityTimeline(ctx.orgId) };
  return intelligenceOverview(ctx.orgId);
}, { permission: "intelligence.read" });
