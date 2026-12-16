import { prisma } from "@/server/db";
import { sha256Hex, randomToken } from "@/server/crypto";
import { AppError } from "@/server/errors";
import bcrypt from "bcryptjs";
import type { Role } from "@/server/rbac";
import type { Actor } from "@/server/rbac";

const SESSION_TTL_DAYS = 14;
export const SESSION_COOKIE =
  process.env.NODE_ENV === "production" ? "__Host-pacterra_session" : "pacterra_session";

export interface SessionContext {
  sessionId: string;
  userId: string;
  activeOrgId: string;
  memberships: { orgId: string; role: Role; orgName: string; orgKind: string }[];
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function createSession(userId: string, activeOrgId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 3600 * 1000);
  await prisma.session.create({
    data: { userId, tokenHash: sha256Hex(token), activeOrgId, expiresAt },
  });
  return { token, expiresAt };
}

export async function resolveSession(token: string | undefined): Promise<SessionContext | null> {
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { tokenHash: sha256Hex(token) },
    include: {
      user: { include: { memberships: { include: { org: true } } } },
    },
  });
  if (!session || session.expiresAt < new Date()) return null;
  const memberships = session.user.memberships
    .filter((m) => m.status === "ACTIVE")
    .map((m) => ({ orgId: m.orgId, role: m.role as Role, orgName: m.org.name, orgKind: m.org.kind }));
  let activeOrgId = session.activeOrgId;
  if (!memberships.some((m) => m.orgId === activeOrgId)) {
    activeOrgId = memberships[0]?.orgId ?? "";
  }
  return {
    sessionId: session.id,
    userId: session.user.id,
    activeOrgId,
    memberships,
  };
}

export async function destroySession(token: string | undefined): Promise<void> {
  if (!token) return;
  await prisma.session.deleteMany({ where: { tokenHash: sha256Hex(token) } });
}

export async function setActiveOrg(sessionId: string, orgId: string): Promise<void> {
  await prisma.session.update({ where: { id: sessionId }, data: { activeOrgId: orgId } });
}

export function actorFromSession(ctx: SessionContext, role: Role): Actor {
  return { type: "USER", id: ctx.userId, orgId: ctx.activeOrgId, role };
}

export function requireOrg(ctx: SessionContext): string {
  if (!ctx.activeOrgId) {
    throw new AppError("FORBIDDEN", "No active organization. Create or join a workspace first.");
  }
  return ctx.activeOrgId;
}

/**
 * Tenant isolation gate — every authenticated API call passes through here.
 * Resolves the caller's role in the ACTIVE org and asserts they belong to it.
 */
export async function authorizeForOrg(ctx: SessionContext, orgId: string): Promise<{ actor: Actor; role: Role }> {
  const membership = ctx.memberships.find((m) => m.orgId === orgId);
  if (!membership) {
    throw new AppError("TENANT_ISOLATION", "Not a member of this organization");
  }
  const role = membership.role;
  return { actor: actorFromSession(ctx, role), role };
}
