import { route } from "@/server/api";
import { orgOverview, listAuditForOrg, inviteMember } from "@/server/domains/organization";
import { z } from "zod";
import { ROLES } from "@/server/rbac";

export const GET = route(async (ctx) => {
  const view = new URL(ctx.req.url).searchParams.get("view") ?? "overview";
  if (view === "audit") {
    return { audit: await listAuditForOrg(ctx.orgId, 150) };
  }
  return orgOverview(ctx.orgId);
}, { permission: "org.read" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.object({
      action: z.literal("invite"),
      email: z.string().email(),
      role: z.enum(ROLES),
      title: z.string().max(100).default(""),
    })
  );
  return inviteMember({ email: input.email, role: input.role, title: input.title }, ctx.actor, ctx.ip);
}, { permission: "org.member.manage" });
