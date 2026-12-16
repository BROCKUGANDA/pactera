// F16c regression test — the refund dispute gate is real: an OPEN dispute
// on the refund scope blocks execution even with an approved REFUND.

import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { executeRefund } from "@/server/domains/settlement";
import { mkUserOrg, uniqueAddress } from "./fixtures";

describe("refund dispute gate (F16c)", () => {
  it("blocks refund while a dispute is OPEN on the obligation", async () => {
    const buyer = await mkUserOrg("rg-buyer", "Refund Gate Buyer", "OWNER");
    const approver = await mkUserOrg("rg-approver", "Approver Person", "ADMIN");
    await prisma.membership.create({ data: { userId: approver.user.id, orgId: buyer.org.id, role: "ADMIN" } });
    const approverMembership = await prisma.membership.findUnique({
      where: { userId_orgId: { userId: approver.user.id, orgId: buyer.org.id } },
    });

    const supplier = await mkUserOrg("rg-supplier", "Refund Gate Supplier", "OWNER", "SUPPLIER");
    const agreement = await prisma.agreement.create({
      data: {
        orgId: buyer.org.id, reference: `PT-RG-${Date.now()}`, title: "Gate fixture",
        totalMinor: "100000000", buyerOrgId: buyer.org.id, supplierOrgId: supplier.org.id,
        createdById: buyer.user.id, status: "FUNDED",
      },
    });
    await prisma.escrowAccount.create({
      data: {
        agreementId: agreement.id, address: uniqueAddress(), executor: "native-escrow",
        keyRef: "escrow-key", status: "FUNDED", fundedMinor: "100000000",
      },
    });
    const obligation = await prisma.obligation.create({
      data: { agreementId: agreement.id, key: "M1", ordinal: 1, title: "M1", allocationMinor: "100000000", status: "DISPUTED", dependsOn: "[]", evidenceReq: "[]" },
    });
    await prisma.dispute.create({
      data: {
        agreementId: agreement.id, obligationId: obligation.id, openedByOrgId: buyer.org.id,
        reason: "NON_DELIVERY", detail: "Still waiting for delivery at gate.", status: "OPEN",
      },
    });
    await prisma.approval.create({
      data: {
        orgId: buyer.org.id, kind: "REFUND", objectRef: agreement.id,
        summary: "Refund approval (gate test)", requiredRole: "ADMIN", status: "APPROVED",
        decidedById: approverMembership?.id ?? null, decidedAt: new Date(), createdById: buyer.user.id,
      },
    });
    await prisma.treasuryAccount.create({
      data: { orgId: buyer.org.id, address: uniqueAddress(), label: "Operations treasury", kind: "OPERATIONS", keyRef: "buyer-key", isPlatformCustodial: true },
    });

    await expect(executeRefund(agreement.id, buyer.actor, { obligationId: obligation.id }))
      .rejects.toMatchObject({ code: "SETTLEMENT_INELIGIBLE" });
  });
});
