import { route } from "@/server/api";
import { getAgreementForOrg, agreementActivity } from "@/server/domains/agreements";
import { listBundlesForOrg } from "@/server/domains/evidence";

/** Agreement detail — the proof-carrying transaction surface. */
export const GET = route(async (ctx) => {
  const agreement = await getAgreementForOrg(ctx.params.id, ctx.orgId);
  const [activity, bundles] = await Promise.all([
    agreementActivity(ctx.params.id, ctx.orgId),
    listBundlesForOrg(ctx.orgId),
  ]);
  const agreementBundles = bundles.filter((b) => b.obligation.agreementId === ctx.params.id);
  return { agreement, activity, bundles: agreementBundles };
}, { permission: "agreement.read" });
