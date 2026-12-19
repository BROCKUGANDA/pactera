import { route } from "@/server/api";
import { evidenceDocumentUrl } from "@/server/domains/evidence";

// Expiring download URL for an evidence document (participants only).
export const GET = route(async (ctx) => {
  return evidenceDocumentUrl(ctx.params.id, ctx.orgId);
}, { permission: "evidence.submit", rateLimit: { limit: 60, windowMs: 60000 } });
