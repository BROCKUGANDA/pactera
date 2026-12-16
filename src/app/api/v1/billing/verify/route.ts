import { z } from "zod";
import { route } from "@/server/api";
import { verifyAndActivate } from "@/server/domains/billing";

const VerifySchema = z.object({ reference: z.string().min(1).max(120) });

export const POST = route(async (ctx) => {
  const { reference } = await ctx.body(VerifySchema);
  return verifyAndActivate(reference, ctx.actor, ctx.ip);
});
