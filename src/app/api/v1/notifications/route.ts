import { route } from "@/server/api";
import { listNotifications, markAllRead } from "@/server/domains/notifications";
import { z } from "zod";

export const GET = route(async (ctx) => {
  return listNotifications(ctx.orgId, ctx.actor.id);
}, { permission: "org.read", rateLimit: { limit: 120, windowMs: 60000 } });

export const POST = route(async (ctx) => {
  const input = await ctx.body(z.object({ action: z.literal("mark_all_read") }));
  return markAllRead(ctx.actor.id);
}, { permission: "org.read", rateLimit: { limit: 60, windowMs: 60000 } });
