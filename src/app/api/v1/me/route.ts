import { route } from "@/server/api";
import { prisma } from "@/server/db";

export const GET = route(async (ctx) => {
  const memberships = ctx.session?.memberships ?? [];
  const activeOrgId = ctx.orgId;
  let activeOrg = null;
  if (activeOrgId) {
    const org = await prisma.organization.findUnique({ where: { id: activeOrgId } });
    if (org) {
      const treasury = await prisma.treasuryAccount.findFirst({ where: { orgId: activeOrgId, kind: "OPERATIONS" } });
      activeOrg = {
        id: org.id,
        name: org.name,
        slug: org.slug,
        kind: org.kind,
        country: org.country,
        publicKey: org.publicKey,
        hasTreasury: !!treasury,
      };
    }
  }
  const user = await prisma.user.findUnique({
    where: { id: ctx.actor.id },
    select: { email: true, name: true, avatarHue: true },
  });
  return { user, activeOrg, memberships, role: ctx.role };
});
