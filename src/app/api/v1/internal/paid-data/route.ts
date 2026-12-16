import { route } from "@/server/api";
import { prisma } from "@/server/db";
import { supplierReliability } from "@/server/domains/intelligence";
import { z } from "zod";

/**
 * Data bridge for the paid-API sidecar (apps/paid-api). API-key auth only in
 * practice (Bearer pt_… with scope intelligence.read); the org is resolved
 * from the credential, never from the request body.
 */
export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.object({
      kind: z.enum(["supplier-reliability", "usage-history"]),
      ref: z.string().max(200).default(""),
    })
  );

  if (input.kind === "supplier-reliability") {
    const result = await supplierReliability(ctx.orgId);
    return { kind: input.kind, ...result, fetchedAt: new Date().toISOString() };
  }

  const instructions = await prisma.paymentInstruction.findMany({
    where: { orgId: ctx.orgId },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true, direction: true, status: true, amountMinor: true,
      assetCode: true, txHash: true, createdAt: true,
    },
  });
  return {
    kind: input.kind,
    instructions,
    methodology: "Latest 20 settlement instructions for the credential's organization (minor units).",
    fetchedAt: new Date().toISOString(),
  };
}, { permission: "intelligence.read", rateLimit: { limit: 60, windowMs: 60000 } });
