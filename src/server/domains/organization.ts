// ─────────────────────────────────────────────────────────────────────────────
// Organizations & Governance — registration, membership, roles, policies,
// dispute workflows (recovery path) and the audit trail surface.
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { hashPassword, verifyPassword, createSession, SESSION_COOKIE } from "@/server/auth";
import type { Actor, Role } from "@/server/rbac";
import { z } from "zod";
import { randomToken, sha256Hex } from "@/server/crypto";
import { TRIAL_DAYS } from "@/server/domains/billing";
import { env } from "@/server/config";
import { notifyAgreementParties, notifyEmail, notifyOrgAdmins, notifyUser } from "@/server/email/dispatch";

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
  if (existing) throw new AppError("VALIDATION_ERROR", "Unable to create account with these details");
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
            create: {
              name: input.orgName,
              slug,
              kind: input.orgKind,
              country: input.country,
              // Freemium onboarding: 7-day full-access trial from signup.
              trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
            },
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
  void notifyUser(user.id, "auth.welcome_trial", {
    name: input.name,
    orgName: input.orgName,
    trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  }, orgId);
  return { userId: user.id, orgId, token: session.token };
}

// Dummy bcrypt hash (of a random token) so unknown-email sign-ins cost the same
// compare as real ones — no user-enumeration timing oracle.
let dummyHashPromise: Promise<string> | null = null;
function dummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomToken(24));
  return dummyHashPromise;
}

export async function signIn(input: z.infer<typeof SignInSchema>, ip?: string): Promise<{ token: string; userId: string }> {
  const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() }, include: { memberships: true } });
  const passwordOk = await verifyPassword(input.password, user?.passwordHash ?? (await dummyPasswordHash()));
  if (!user || !passwordOk) {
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
  if (input.role === "OWNER") {
    throw new AppError("INVITE_ROLE_NOT_ALLOWED", "Ownership cannot be granted by invite — use role update by an existing OWNER");
  }
  const email = input.email.toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });
  let userId = user?.id;
  if (!userId) {
    // Placeholder user: password is unknowable; access only via invite acceptance.
    const tempPassword = randomToken(32);
    const created = await prisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword(tempPassword),
        name: email.split("@")[0],
      },
    });
    userId = created.id;
  }
  const existingMembership = await prisma.membership.findUnique({
    where: { userId_orgId: { userId, orgId: actor.orgId } },
  });
  if (existingMembership) {
    throw new AppError("CONFLICT", "User is already a member of this organization — use role update");
  }
  const membership = await prisma.membership.create({
    data: { userId, orgId: actor.orgId, role: input.role, title: input.title ?? "", status: "INVITED" },
  });
  const inviteToken = randomToken(32);
  const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  await prisma.inviteToken.create({
    data: { email, tokenHash: sha256Hex(inviteToken), orgId: actor.orgId, role: input.role, title: input.title ?? "", expiresAt },
  });
  await audit({
    orgId: actor.orgId, actor, action: "organization.member_invited",
    resourceType: "membership", resourceId: membership.id,
    after: { email, role: input.role, expiresAt: expiresAt.toISOString() }, ip,
  });
  // inviteToken is shown once to the inviting admin (acceptance link), never stored.
  void (async () => {
    const [org, inviter] = await Promise.all([
      prisma.organization.findUnique({ where: { id: actor.orgId }, select: { name: true } }),
      prisma.user.findUnique({ where: { id: actor.id }, select: { name: true } }),
    ]);
    await notifyEmail(email, "auth.member_invited", {
      orgName: org?.name ?? "PACTERRA workspace",
      inviter: inviter?.name ?? "A workspace admin",
      role: input.role,
      ttlDays: 7,
      inviteUrl: `${env.APP_URL.replace(/\/$/, "")}/invite?token=${inviteToken}`,
    }, actor.orgId);
  })();
  return { ...membership, inviteToken, inviteExpiresAt: expiresAt };
}

/** Role change for an existing member — audited, last-owner guarded. */
export async function updateMemberRole(membershipId: string, newRole: Role, actor: Actor, ip?: string) {
  const membership = await prisma.membership.findUnique({ where: { id: membershipId } });
  if (!membership) throw new AppError("NOT_FOUND", "Membership not found");
  if (membership.orgId !== actor.orgId) throw new AppError("TENANT_ISOLATION", "Membership belongs to another workspace");
  if (newRole === "OWNER" && actor.role !== "OWNER") {
    throw new AppError("FORBIDDEN", "Only an OWNER may grant ownership");
  }
  if (membership.role === "OWNER" && newRole !== "OWNER") {
    const owners = await prisma.membership.count({ where: { orgId: actor.orgId, role: "OWNER", status: "ACTIVE" } });
    if (owners <= 1) throw new AppError("LAST_OWNER", "Cannot demote the last OWNER of this organization");
  }
  const updated = await prisma.membership.update({ where: { id: membershipId }, data: { role: newRole } });
  await audit({
    orgId: actor.orgId, actor, action: "organization.member_role_updated",
    resourceType: "membership", resourceId: membershipId,
    before: { role: membership.role }, after: { role: newRole }, ip,
  });
  return updated;
}

/** Accept an organization invite: set password, activate membership, open session. */
export async function acceptInvite(input: { token: string; password: string; name?: string }, ip?: string): Promise<{ userId: string; orgId: string; token: string }> {
  const invite = await prisma.inviteToken.findUnique({ where: { tokenHash: sha256Hex(input.token) } });
  if (!invite || invite.consumedAt || invite.expiresAt < new Date()) {
    throw new AppError("VALIDATION_ERROR", "Invite link is invalid or expired");
  }
  const user = await prisma.user.findUnique({ where: { email: invite.email } });
  if (!user) throw new AppError("VALIDATION_ERROR", "Invite link is invalid or expired");
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword(input.password),
      ...(input.name ? { name: input.name } : {}),
    },
  });
  await prisma.inviteToken.update({ where: { id: invite.id }, data: { consumedAt: new Date() } });
  await prisma.membership.updateMany({
    where: { userId: user.id, orgId: invite.orgId, status: "INVITED" },
    data: { status: "ACTIVE" },
  });
  const session = await createSession(user.id, invite.orgId);
  await audit({
    orgId: invite.orgId,
    actor: { type: "USER", id: user.id, orgId: invite.orgId, role: invite.role as Role },
    action: "organization.invite_accepted",
    resourceType: "membership", resourceId: "",
    after: { email: invite.email }, ip,
  });
  void (async () => {
    const org = await prisma.organization.findUnique({ where: { id: invite.orgId }, select: { name: true } });
    await notifyOrgAdmins(invite.orgId, "auth.member_joined", {
      name: user.name,
      email: invite.email,
      orgName: org?.name ?? "Your workspace",
      role: invite.role,
    });
  })();
  return { userId: user.id, orgId: invite.orgId, token: session.token };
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
  // No unconditional global chain scan here (that made every org page load a
  // platform-wide audit walk). The Organization page calls the explicit
  // verify_audit_chain action, which is org-scoped.
  return { org, policies, approvals, auditChain: null as null };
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
  void notifyAgreementParties(agreement.id, "all", "dispute.opened", {
    reference: agreement.reference,
    agreementTitle: agreement.title,
    agreementId: agreement.id,
    milestone: obligation.key,
    reason: input.detail ? `${input.reason} — ${input.detail}` : input.reason,
  });
  return dispute;
}

export async function assignReviewer(disputeId: string, reviewerMembershipId: string, actor: Actor, ip?: string) {
  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId }, include: { agreement: true } });
  if (!dispute) throw new AppError("NOT_FOUND", "Dispute not found");
  if (!dispute.agreement.verifierOrgId) {
    throw new AppError("VERIFIER_NOT_DESIGNATED", "Agreement has no designated verifier organization — assign one before review");
  }
  if (dispute.agreement.verifierOrgId !== actor.orgId) {
    throw new AppError("TENANT_ISOLATION", "Only the designated verifier organization may review");
  }
  if (dispute.status !== "OPEN") throw new AppError("STATE_TRANSITION_INVALID", `Dispute is ${dispute.status}`);
  const reviewer = await prisma.membership.findUnique({ where: { id: reviewerMembershipId } });
  if (!reviewer || reviewer.orgId !== dispute.agreement.verifierOrgId || reviewer.orgId === dispute.openedByOrgId) {
    throw new AppError("POLICY_DENIED", "Reviewer must belong to the designated verifier organization and not the disputing organization");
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
  // Resolver tenancy: only the assigned reviewer's org, or the buying org.
  const reviewerMembership = dispute.reviewerId
    ? await prisma.membership.findUnique({ where: { id: dispute.reviewerId } })
    : null;
  const isBuyerOrg = actor.orgId === dispute.agreement.buyerOrgId;
  const isReviewerOrg = !!reviewerMembership && reviewerMembership.orgId === actor.orgId;
  if (!isBuyerOrg && !isReviewerOrg) {
    throw new AppError("TENANT_ISOLATION", "Only the assigned reviewer or the buying organization may resolve this dispute");
  }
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
      createdById: actor.type === "USER" ? actor.id : null,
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
  void notifyAgreementParties(dispute.agreementId, "all", "dispute.resolved", {
    reference: dispute.agreement.reference,
    agreementTitle: dispute.agreement.title,
    agreementId: dispute.agreementId,
    milestone: dispute.obligationId,
    resolution: `${resolution.outcome} — ${resolution.note}`,
  });
  return { status: statusMap[resolution.outcome] };
}
