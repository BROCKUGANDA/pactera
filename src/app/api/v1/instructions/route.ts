import { route } from "@/server/api";
import { prisma } from "@/server/db";

export const GET = route(async (ctx) => {
  const instructions = await prisma.paymentInstruction.findMany({
    where: { orgId: ctx.orgId },
    include: {
      receipt: true,
      obligation: { select: { key: true, title: true } },
      agreement: { select: { reference: true, title: true, status: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return { instructions };
}, { permission: "settlement.read" });
