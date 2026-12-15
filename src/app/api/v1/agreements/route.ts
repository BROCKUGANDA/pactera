import { route } from "@/server/api";
import {
  createAgreement,
  listAgreementsForOrg,
  getAgreementForOrg,
  amendAgreement,
  AgreementInputSchema,
} from "@/server/domains/agreements";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const id = new URL(ctx.req.url).searchParams.get("id");
  if (id) return getAgreementForOrg(id, ctx.orgId);
  return { agreements: await listAgreementsForOrg(ctx.orgId) };
}, { permission: "agreement.read" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(AgreementInputSchema);
  return createAgreement(input, ctx.actor, ctx.ip);
}, { permission: "agreement.write", rateLimit: { limit: 30, windowMs: 60000 } });

export const PATCH = route(async (ctx) => {
  const input = await ctx.body(AgreementInputSchema.and(z.object({ changeNote: z.string().default("Amendment") })));
  const { changeNote, ...rest } = input;
  return amendAgreement(ctx.params.id, rest, ctx.actor, changeNote);
}, { permission: "agreement.write" });
