import { route } from "@/server/api";
import { listSuppliersPublic } from "@/server/domains/procurement";

export const GET = route(
  async (ctx) => {
    const category = new URL(ctx.req.url).searchParams.get("category") ?? undefined;
    const suppliers = await listSuppliersPublic(category);
    return {
      suppliers: suppliers.map((s) => ({
        org: { id: s.org.id, name: s.org.name, kind: s.org.kind, country: s.org.country },
        summary: s.summary,
        categories: JSON.parse(s.categories || "[]"),
        leadTimeDays: s.leadTimeDays,
        reliability: s.reliability,
        verified: s.verified,
      })),
    };
  },
  { auth: "optional" }
);
