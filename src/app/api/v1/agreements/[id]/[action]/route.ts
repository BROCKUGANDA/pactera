import { route } from "@/server/api";
import {
  getAgreementForOrg,
  submitForAcceptance,
  acceptAgreement,
  agreementActivity,
  AGREEMENT_TEMPLATES,
} from "@/server/domains/agreements";
import { ensureEscrow } from "@/server/domains/settlement";
import { listBundlesForOrg } from "@/server/domains/evidence";
import { openDispute, DisputeSchema } from "@/server/domains/organization";
import { AppError } from "@/server/errors";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const agreement = await getAgreementForOrg(ctx.params.id, ctx.orgId);
  const [activity, bundles] = await Promise.all([
    agreementActivity(ctx.params.id, ctx.orgId),
    listBundlesForOrg(ctx.orgId),
  ]);
  const agreementBundles = bundles.filter((b) => b.obligation.agreementId === ctx.params.id);
  return { agreement, activity, bundles: agreementBundles };
}, { permission: "agreement.read" });

export const POST = route(async (ctx) => {
  const action = ctx.params.action;
  switch (action) {
    case "submit":
      return submitForAcceptance(ctx.params.id, ctx.actor);
    case "accept":
      return acceptAgreement(ctx.params.id, ctx.actor);
    case "escrow":
      return ensureEscrow(ctx.params.id, ctx.actor);
    case "activity":
      return agreementActivity(ctx.params.id, ctx.orgId);
    case "dispute": {
      const input = await ctx.body(DisputeSchema);
      return openDispute(input, ctx.actor, ctx.ip);
    }
    default:
      throw new AppError("NOT_FOUND", `Unknown agreement action ${action}`);
  }
}, { permission: "agreement.write", rateLimit: { limit: 60, windowMs: 60000 } });
