import { z } from "zod";
import { route } from "@/server/api";
import { AppError } from "@/server/errors";
import { initializeCheckout } from "@/server/domains/billing";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";

const CheckoutSchema = z.object({
  plan: z.enum(["starter", "pro"]),
  cycle: z.enum(["monthly", "yearly"]).default("monthly"),
});

export const POST = route(async (ctx) => {
  if (ctx.role !== "OWNER" && ctx.role !== "ADMIN") {
    throw new AppError("FORBIDDEN", "Only organization owners and admins can manage billing");
  }
  const { plan, cycle } = await ctx.body(CheckoutSchema);
  const user = await prisma.user.findUnique({ where: { id: ctx.actor.id }, select: { email: true } });
  if (!user) throw new AppError("UNAUTHENTICATED", "Sign in required");
  const result = await initializeCheckout({ orgId: ctx.orgId, email: user.email, plan, cycle });
  await audit({
    orgId: ctx.orgId,
    actor: ctx.actor,
    action: "billing.checkout_initialized",
    resourceType: "subscription_payment",
    resourceId: result.paymentId,
    after: { plan, cycle, reference: result.reference },
    ip: ctx.ip,
  });
  return result;
});
