import { route } from "@/server/api";
import { getBillingStatus, PLANS } from "@/server/domains/billing";
import { env } from "@/server/config";

export const GET = route(async (ctx) => {
  const status = await getBillingStatus(ctx.orgId);
  return {
    ...status,
    currency: env.PAYSTACK_CURRENCY,
    plans: Object.entries(PLANS).map(([id, p]) => ({
      id,
      name: p.name,
      tagline: p.tagline,
      monthlyMinor: p.monthlyMinor,
      yearlyMinor: p.yearlyMinor,
      features: p.features,
    })),
  };
});
