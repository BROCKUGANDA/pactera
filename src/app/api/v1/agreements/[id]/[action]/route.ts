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
import { hasPermission, type Permission } from "@/server/rbac";
import { z } from "zod";

const ACTION_PERMISSIONS: Record<string, Permission> = {
  submit: "agreement.write",
  accept: "agreement.accept",
  escrow: "agreement.write",
  activity: "agreement.read",
  dispute: "dispute.open",
};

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
  const needed = ACTION_PERMISSIONS[action];
  if (!needed) throw new AppError("NOT_FOUND", `Unknown agreement action ${action}`);
  if (!hasPermission(ctx.role, needed)) {
    throw new AppError("FORBIDDEN", `Role ${ctx.role} lacks permission ${needed}`);
  }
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
}, { rateLimit: { limit: 60, windowMs: 60000 } });
