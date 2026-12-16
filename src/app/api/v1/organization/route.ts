import { route } from "@/server/api";
import { orgOverview, listAuditForOrg, inviteMember, updateMemberRole } from "@/server/domains/organization";
import { prisma } from "@/server/db";
import { audit, verifyAuditChain } from "@/server/audit";
import { AppError } from "@/server/errors";
import { z } from "zod";
import { ROLES } from "@/server/rbac";

export const GET = route(async (ctx) => {
  const url = new URL(ctx.req.url);
  const view = url.searchParams.get("view") ?? "overview";
  if (view === "audit") {
    const action = url.searchParams.get("action") ?? "";
    const resourceType = url.searchParams.get("resource") ?? "";
    const actorType = url.searchParams.get("actor_type") ?? "";
    const where = {
      orgId: ctx.orgId,
      ...(action ? { action: { contains: action, mode: "insensitive" as const } } : {}),
      ...(resourceType ? { resourceType } : {}),
      ...(actorType ? { actorType } : {}),
    };
    return { audit: await listAuditForOrg(ctx.orgId, 150).then((rows) => rows.filter((r) =>
      (!action || r.action.toLowerCase().includes(action.toLowerCase())) &&
      (!resourceType || r.resourceType === resourceType) &&
      (!actorType || r.actorType === actorType)
    )) , where: { action, resourceType, actorType } };
  }
  if (view === "sessions") {
    // Sessions of the current user only — never another user's tokens.
    const sessions = await prisma.session.findMany({
      where: { userId: ctx.actor.id, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, createdAt: true, expiresAt: true, activeOrgId: true },
    });
    return { sessions, currentSessionId: ctx.session?.sessionId ?? null };
  }
  return orgOverview(ctx.orgId);
}, { permission: "org.read" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.union([
      z.object({
        action: z.literal("invite"),
        email: z.string().email(),
        role: z.enum(ROLES),
        title: z.string().max(100).default(""),
      }),
      z.object({
        action: z.literal("update_org"),
        name: z.string().min(2).max(120).optional(),
        country: z.string().min(2).max(56).optional(),
      }),
      z.object({ action: z.literal("revoke_sessions"), keepCurrent: z.boolean().default(true) }),
      z.object({ action: z.literal("verify_audit_chain") }),
      z.object({ action: z.literal("update_member_role"), membershipId: z.string(), role: z.enum(ROLES) }),
    ])
  );
  if (input.action === "invite") {
    return inviteMember({ email: input.email, role: input.role, title: input.title }, ctx.actor, ctx.ip);
  }
  if (input.action === "update_org") {
    // Only the active org is touched; changes are audited with before/after.
    const org = await prisma.organization.findUnique({ where: { id: ctx.orgId } });
    if (!org) throw new AppError("NOT_FOUND", "Organization not found");
    const data: { name?: string; country?: string } = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.country !== undefined) data.country = input.country;
    if (Object.keys(data).length === 0) throw new AppError("VALIDATION_ERROR", "Nothing to update");
    const updated = await prisma.organization.update({ where: { id: ctx.orgId }, data, select: { id: true, name: true, country: true } });
    await audit({
      orgId: ctx.orgId, actor: ctx.actor, action: "org.settings_updated",
      resourceType: "organization", resourceId: ctx.orgId,
      before: { name: org.name, country: org.country },
      after: data,
      ip: ctx.ip,
    });
    return updated;
  }
  if (input.action === "revoke_sessions") {
    // Revoke every session of the current user (optionally keep this device).
    const deleted = await prisma.session.deleteMany({
      where: {
        userId: ctx.actor.id,
        ...(input.keepCurrent && ctx.session ? { id: { not: ctx.session.sessionId } } : {}),
      },
    });
    await audit({
      orgId: ctx.orgId, actor: ctx.actor, action: "auth.sessions_revoked",
      resourceType: "session", resourceId: ctx.actor.id,
      after: { revoked: deleted.count, keptCurrent: input.keepCurrent },
      ip: ctx.ip,
    });
    return { revoked: deleted.count };
  }
  if (input.action === "update_member_role") {
    return updateMemberRole(input.membershipId, input.role, ctx.actor, ctx.ip);
  }
  if (input.action === "verify_audit_chain") {
    return verifyAuditChain(ctx.orgId);
  }
  throw new AppError("NOT_FOUND", "Unknown organization action");
}, { permission: "org.member.manage", rateLimit: { limit: 30, windowMs: 60000 } });
