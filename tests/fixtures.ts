// Shared fixtures for Phase 9 hardening tests (not a test file itself).

import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth";
import type { Actor } from "@/server/rbac";

const rand = () => `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
export const uniqueAddress = (prefix = "G") =>
  `${prefix}${"A".repeat(50)}${String(Math.floor(Math.random() * 100000)).padStart(5, "0")}`;

export async function mkUserOrg(name: string, orgName: string, role: Actor["role"] = "OWNER", kind = "BUYER") {
  const user = await prisma.user.create({
    data: {
      email: `${name}-${rand()}@fx.test`,
      passwordHash: await hashPassword("test-password-123"),
      name,
    },
  });
  const org = await prisma.organization.create({
    data: { name: orgName, slug: `${name}-org-${rand()}`, kind },
  });
  const membership = await prisma.membership.create({
    data: { userId: user.id, orgId: org.id, role: role ?? "OWNER" },
  });
  const actor: Actor = { type: "USER", id: user.id, orgId: org.id, role: role ?? "OWNER" };
  return { user, org, membership, actor };
}

export interface SettlementFixture {
  creator: Awaited<ReturnType<typeof mkUserOrg>>;
  approver: Awaited<ReturnType<typeof mkUserOrg>>;
  supplierOrgId: string;
  agreementId: string;
  obligationId: string;
  instructionId: string;
  approvalId: string;
  allocationMinor: string;
}

/**
 * Direct-row settlement fixture: FUNDED agreement + escrow, AUTHORIZED
 * obligation, RELEASE instruction linked to an APPROVED approval.
 * Executor/network are mocked by the importing test file.
 */
export async function mkReleaseFixture(opts: {
  deciderRole?: string;
  deciderIsCreator?: boolean;
  requiredRole?: string;
}): Promise<SettlementFixture> {
  const tag = rand();
  const creator = await mkUserOrg(`creator${tag}`, "Creator Org", "OWNER");
  const approver = opts.deciderIsCreator
    ? creator
    : await mkUserOrg(`approver${tag}`, "Approver Org", (opts.deciderRole as Actor["role"]) ?? "ADMIN");
  if (!opts.deciderIsCreator) {
    // Approver must belong to the SAME org (approval decidedBy is a membership there).
    await prisma.membership.create({
      data: { userId: approver.user.id, orgId: creator.org.id, role: (opts.deciderRole as Actor["role"]) ?? "ADMIN" },
    });
    approver.actor = { ...approver.actor, orgId: creator.org.id };
  }
  const deciderMembership = opts.deciderIsCreator
    ? creator.membership
    : await prisma.membership.findUnique({
        where: { userId_orgId: { userId: approver.user.id, orgId: creator.org.id } },
      });

  const supplier = await mkUserOrg(`supplier${tag}`, "Supplier Org", "OWNER", "SUPPLIER");
  await prisma.treasuryAccount.create({
    data: { orgId: supplier.org.id, address: uniqueAddress(), label: "Operations treasury", kind: "OPERATIONS", keyRef: "supplier-treasury-key", isPlatformCustodial: true },
  });
  await prisma.treasuryAccount.create({
    data: { orgId: creator.org.id, address: uniqueAddress(), label: "Operations treasury", kind: "OPERATIONS", keyRef: "buyer-treasury-key", isPlatformCustodial: true },
  });

  const agreement = await prisma.agreement.create({
    data: {
      orgId: creator.org.id,
      reference: `PT-FX-${tag}`,
      title: "Fixture agreement",
      totalMinor: "1000000000",
      buyerOrgId: creator.org.id,
      supplierOrgId: supplier.org.id,
      createdById: creator.user.id,
      status: "FUNDED",
    },
  });
  await prisma.escrowAccount.create({
    data: {
      agreementId: agreement.id,
      address: uniqueAddress(),
      executor: "native-escrow",
      keyRef: "escrow-key",
      status: "FUNDED",
      fundedMinor: "1000000000",
      releasedMinor: "0",
      refundedMinor: "0",
    },
  });
  const allocationMinor = "100000000";
  const obligation = await prisma.obligation.create({
    data: {
      agreementId: agreement.id, key: "M1", ordinal: 1, title: "Milestone 1",
      allocationMinor, status: "AUTHORIZED", dependsOn: "[]", evidenceReq: "[]",
    },
  });
  const approval = await prisma.approval.create({
    data: {
      orgId: creator.org.id,
      kind: "RELEASE",
      objectRef: obligation.id,
      summary: "Fixture release approval",
      requiredRole: opts.requiredRole ?? "ADMIN",
      status: "APPROVED",
      decidedById: deciderMembership?.id ?? null,
      decidedAt: new Date(),
      createdById: creator.user.id,
    },
  });
  const instruction = await prisma.paymentInstruction.create({
    data: {
      orgId: creator.org.id,
      agreementId: agreement.id,
      obligationId: obligation.id,
      direction: "RELEASE",
      amountMinor: allocationMinor,
      assetCode: "XLM",
      destination: "",
      idempotencyKey: `release_${obligation.id}`,
      status: "AUTHORIZED",
      authorizationId: approval.id,
      createdById: creator.user.id,
    },
  });

  return {
    creator, approver,
    supplierOrgId: supplier.org.id,
    agreementId: agreement.id,
    obligationId: obligation.id,
    instructionId: instruction.id,
    approvalId: approval.id,
    allocationMinor,
  };
}
