import { z } from "zod";
import { route } from "@/server/api";
import { AppError } from "@/server/errors";
import { refundPayment } from "@/server/domains/billing";

const RefundSchema = z.object({ paymentId: z.string().min(1) });

export const POST = route(async (ctx) => {
  if (ctx.role !== "OWNER" && ctx.role !== "ADMIN") {
    throw new AppError("FORBIDDEN", "Only organization owners and admins can request refunds");
  }
  const { paymentId } = await ctx.body(RefundSchema);
  return refundPayment(paymentId, ctx.actor, ctx.ip);
});
