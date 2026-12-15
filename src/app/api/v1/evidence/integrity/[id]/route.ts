import { route } from "@/server/api";
import { verifyIntegrity } from "@/server/domains/evidence";

export const GET = route(async (ctx) => {
  return verifyIntegrity(ctx.params.id, ctx.orgId);
}, { permission: "evidence.submit" });
