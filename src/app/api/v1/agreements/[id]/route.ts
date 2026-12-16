import { route } from "@/server/api";
import { getAgreementForOrg, agreementActivity } from "@/server/domains/agreements";
import { listBundlesForOrg } from "@/server/domains/evidence";
import { prisma } from "@/server/db";

/** Agreement detail — the proof-carrying transaction surface. */
export const GET = route(async (ctx) => {
  const agreement = await getAgreementForOrg(ctx.params.id, ctx.orgId);
  const [activity, bundles, revisions] = await Promise.all([
    agreementActivity(ctx.params.id, ctx.orgId),
    listBundlesForOrg(ctx.orgId),
    prisma.agreementRevision.findMany({
      where: { agreementId: ctx.params.id },
      orderBy: { revision: "desc" },
      select: { id: true, revision: true, changeNote: true, createdAt: true },
    }),
  ]);
  const agreementBundles = bundles.filter((b) => b.obligation.agreementId === ctx.params.id);
  return { agreement, activity, bundles: agreementBundles, revisions };
}, { permission: "agreement.read" });
