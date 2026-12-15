// ─────────────────────────────────────────────────────────────────────────────
// Organizations & Governance — registration, membership, roles, policies,
// dispute workflows (recovery path) and the audit trail surface.
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit, verifyAuditChain } from "@/server/audit";
import { hashPassword, verifyPassword, createSession, SESSION_COOKIE } from "@/server/auth";
import type { Actor, Role } from "@/server/rbac";
import { z } from "zod";
import { randomToken } from "@/server/crypto";

export const SignUpSchema = z.object({
  email: z.string().email(),
  password: z.string().min(10, "Password must be at least 10 characters"),
  name: z.string().min(2).max(100),
  orgName: z.string().min(2).max(120),
  orgKind: z.enum(["BUYER", "SUPPLIER", "VERIFIER"]).default("BUYER"),
  country: z.string().default(""),
});

export const SignInSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export async function signUp(input: z.infer<typeof SignUpSchema>, ip?: string): Promise<{ userId: string; orgId: string; token: string }> {
  const existing = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
  if (existing) throw new AppError("CONFLICT", "An account with this email already exists");
  const slugBase = input.orgName.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
  const slug = `${slugBase || "org"}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x").slice(0, 4)}`;

  const user = await prisma.user.create({
    data: {
      email: input.email.toLowerCase(),
      passwordHash: await hashPassword(input.password),
      name: input.name,
      avatarHue: Math.floor(Math.random() * 360),
      memberships: {
        create: {
          role: "OWNER",
          org: {
            create: { name: input.orgName, slug, kind: input.orgKind, country: input.country },
          },
        },
      },
    },
    include: { memberships: true },
  });
  const orgId = user.memberships[0].orgId;
  const session = await createSession(user.id, orgId);
  const actor: Actor = { type: "USER", id: user.id, orgId, role: "OWNER" };
  await audit({
    orgId, actor, action: "organization.registered",
    resourceType: "organization", resourceId: orgId,
    after: { name: input.orgName, kind: input.orgKind }, ip,
  });
  return { userId: user.id, orgId, token: session.token };
}

export async function signIn(input: z.infer<typeof SignInSchema>, ip?: string): Promise<{ token: string; userId: string }> {
  const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() }, include: { memberships: true } });
  if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
    throw new AppError("UNAUTHENTICATED", "Invalid email or password");
  }
  const session = await createSession(user.id, user.memberships[0]?.orgId ?? "");
  await audit({
    orgId: user.memberships[0]?.orgId,
    actor: { type: "USER", id: user.id, orgId: user.memberships[0]?.orgId ?? "", role: "OWNER" },
    action: "auth.sign_in", resourceType: "session", resourceId: "", ip,
  });
  return { token: session.token, userId: user.id };
}

export async function switchOrg(sessionId: string, orgId: string, userId: string): Promise<void> {
  const membership = await prisma.membership.findUnique({ where: { userId_orgId: { userId, orgId } } });
  if (!membership || membership.status !== "ACTIVE") {
    throw new AppError("TENANT_ISOLATION", "Not a member of this organization");
  }
  const { setActiveOrg } = await import("@/server/auth");
  await setActiveOrg(sessionId, orgId);
}

export async function inviteMember(input: { email: string; role: Role; title?: string }, actor: Actor, ip?: string) {
  const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
  let userId = user?.id;
  if (!userId) {
    // Invite creates a placeholder user with a one-time password reset flow in
    // production; for the demo the invited user signs up with this email.
    const tempPassword = randomToken(12);
    const created = await prisma.user.create({
      data: {
        email: input.email.toLowerCase(),
        passwordHash: await hashPassword(tempPassword),
        name: input.email.split("@")[0],
      },
    });
    userId = created.id;
  }
  const membership = await prisma.membership.upsert({
    where: { userId_orgId: { userId, orgId: actor.orgId } },
    create: { userId, orgId: actor.orgId, role: input.role, title: input.title ?? "", status: "ACTIVE" },
    update: { role: input.role, title: input.title ?? "" },
  });
  await audit({
    orgId: actor.orgId, actor, action: "organization.member_invited",
    resourceType: "membership", resourceId: membership.id,
    after: { email: input.email, role: input.role }, ip,
  });
  return membership;
}

export async function orgOverview(orgId: string) {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    include: {
      members: { include: { user: { select: { name: true, email: true, avatarHue: true } } } },
      agreementsAsBuyer: { select: { id: true, status: true } },
      agreementsAsSupplier: { select: { id: true, status: true } },
    },
  });
  if (!org) throw new AppError("NOT_FOUND", "Organization not found");
  const policies = await prisma.orgPolicy.findMany({ where: { orgId, active: true } });
  const approvals = await prisma.approval.findMany({
    where: { orgId, status: "PENDING" },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const chain = await verifyAuditChain();
  return { org, policies, approvals, auditChain: chain };
}

export async function listAuditForOrg(orgId: string, limit = 100) {
  return prisma.auditLog.findMany({
    where: { orgId },
    orderBy: { seq: "desc" },
    take: limit,
    select: { seq: true, actorType: true, actorId: true, action: true, resourceType: true, resourceId: true, after: true, createdAt: true, hash: true, prevHash: true },
  });
}

// ── Disputes (recovery workflow) ─────────────────────────────────────────────

export const DisputeSchema = z.object({
  obligationId: z.string(),
  reason: z.enum(["NON_DELIVERY", "QUALITY_DISCREPANCY", "EVIDENCE_CONFLICT", "SPECIFICATION_MISMATCH", "OTHER"]),
  detail: z.string().min(10).max(4000),
});

export async function openDispute(input: z.infer<typeof DisputeSchema>, actor: Actor, ip?: string) {
  const obligation = await prisma.obligation.findUnique({ where: { id: input.obligationId }, include: { agreement: { include: { disputes: true } } } });
  if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
  const agreement = obligation.agreement;
  if (![agreement.buyerOrgId, agreement.supplierOrgId, agreement.orgId].includes(actor.orgId)) {
    throw new AppError("TENANT_ISOLATION", "Not a participant of this agreement");
  }
  if (["RELEASED", "CANCELLED"].includes(obligation.status)) {
    throw new AppError("STATE_TRANSITION_INVALID", `Cannot dispute an obligation in state ${obligation.status}`);
  }
  const existing = agreement.disputes.find((d) => d.obligationId === input.obligationId && ["OPEN", "UNDER_REVIEW"].includes(d.status));
  if (existing) throw new AppError("CONFLICT", "An open dispute already exists for this obligation");

  const dispute = await prisma.dispute.create({
    data: {
      agreementId: agreement.id,
      obligationId: input.obligationId,
      openedByOrgId: actor.orgId,
      reason: input.reason,
      detail: input.detail,
    },
  });
  // Only the disputed obligation is held; unrelated milestones continue.
  await prisma.obligation.update({
    where: { id: input.obligationId },
    data: { status: "DISPUTED", statusReason: `Dispute ${dispute.id}: ${input.reason}` },
  });
  await audit({
    orgId: actor.orgId, actor, action: "dispute.opened",
    resourceType: "dispute", resourceId: dispute.id,
    after: { obligation: obligation.key, reason: input.reason }, ip,
  });
  await (await import("@/server/events")).emitEvent({
    topic: "dispute.opened", orgId: agreement.orgId,
    aggregateType: "obligation", aggregateId: input.obligationId,
    payload: { disputeId: dispute.id, reason: input.reason },
  });
  return dispute;
}

export async function assignReviewer(disputeId: string, reviewerMembershipId: string, actor: Actor, ip?: string) {
  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId }, include: { agreement: true } });
  if (!dispute) throw new AppError("NOT_FOUND", "Dispute not found");
  if (dispute.agreement.verifierOrgId && dispute.agreement.verifierOrgId !== actor.orgId) {
    throw new AppError("TENANT_ISOLATION", "Only the designated verifier organization may review");
  }
  if (dispute.status !== "OPEN") throw new AppError("STATE_TRANSITION_INVALID", `Dispute is ${dispute.status}`);
  const reviewer = await prisma.membership.findUnique({ where: { id: reviewerMembershipId } });
  if (!reviewer || reviewer.orgId === dispute.openedByOrgId) {
    throw new AppError("POLICY_DENIED", "Reviewer must not belong to the disputing organization");
  }
  await prisma.dispute.update({
    where: { id: disputeId },
    data: { status: "UNDER_REVIEW", reviewerId: reviewerMembershipId },
  });
  await prisma.obligation.update({
    where: { id: dispute.obligationId },
    data: { status: "ON_HOLD", statusReason: "Dispute under independent review" },
  });
  await audit({
    orgId: actor.orgId, actor, action: "dispute.under_review",
    resourceType: "dispute", resourceId: disputeId,
    after: { reviewer: reviewerMembershipId }, ip,
  });
  return { status: "UNDER_REVIEW" };
}

export async function resolveDispute(
  disputeId: string,
  resolution: { outcome: "RELEASE" | "REFUND" | "PARTIAL" | "WITHDRAWN"; note: string },
  actor: Actor,
  ip?: string
) {
  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId }, include: { agreement: true } });
  if (!dispute) throw new AppError("NOT_FOUND", "Dispute not found");
  if (dispute.status !== "UNDER_REVIEW") throw new AppError("STATE_TRANSITION_INVALID", `Dispute is ${dispute.status}`);
  const statusMap = {
    RELEASE: "RESOLVED_RELEASE",
    REFUND: "RESOLVED_REFUND",
    PARTIAL: "RESOLVED_PARTIAL",
    WITHDRAWN: "WITHDRAWN",
  } as const;
  await prisma.dispute.update({
    where: { id: disputeId },
    data: { status: statusMap[resolution.outcome], resolution: resolution.note, resolvedAt: new Date() },
  });
  if (resolution.outcome === "WITHDRAWN") {
    await prisma.obligation.update({
      where: { id: dispute.obligationId },
      data: { status: "EVIDENCE_SUBMITTED", statusReason: "Dispute withdrawn — bundle back in review" },
    });
  }
  // RELEASE / REFUND / PARTIAL create the required approval in the BUYING
  // organization's inbox (the paying party authorizes), but the actual money
  // movement still goes through the settlement engine's authorization gate —
  // resolution alone never moves funds.
  await prisma.approval.create({
    data: {
      orgId: dispute.agreement.buyerOrgId,
      kind: resolution.outcome === "REFUND" ? "REFUND" : "RELEASE",
      objectRef: resolution.outcome === "REFUND" ? dispute.agreementId : dispute.obligationId,
      summary: `Dispute ${disputeId} resolved: ${resolution.outcome}. ${resolution.note}`,
      requiredRole: "ADMIN",
      status: "PENDING",
    },
  });
  await audit({
    orgId: actor.orgId, actor, action: "dispute.resolved",
    resourceType: "dispute", resourceId: disputeId,
    after: { outcome: resolution.outcome, note: resolution.note }, ip,
  });
  await (await import("@/server/events")).emitEvent({
    topic: "dispute.resolved", orgId: actor.orgId,
    aggregateType: "obligation", aggregateId: dispute.obligationId,
    payload: { outcome: resolution.outcome },
  });
  return { status: statusMap[resolution.outcome] };
}
