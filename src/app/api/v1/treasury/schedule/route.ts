import { route } from "@/server/api";
import { ScheduledPaymentSchema } from "@/server/domains/treasury";
import { schedulePayment } from "@/server/domains/treasury";

export const POST = route(async (ctx) => {
  const input = await ctx.body(ScheduledPaymentSchema);
  return schedulePayment(input, ctx.actor, ctx.ip);
}, { permission: "treasury.admin", rateLimit: { limit: 30, windowMs: 60000 } });
