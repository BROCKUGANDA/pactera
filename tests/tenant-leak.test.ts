// F2/F3/F12 regression tests — cross-tenant event leaks and dispute/
// challenge/eligibility IDORs must be closed.

import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { agreementActivity } from "@/server/domains/agreements";
import { assignReviewer, resolveDispute } from "@/server/domains/organization";
import { resolveChallenge } from "@/server/domains/evidence";
import { evaluateReleaseEligibility } from "@/server/domains/settlement";
import { mkUserOrg } from "./fixtures";

async function mkAgreementWithObligation(actorOrgId: string, creatorId: string, opts: { verifierOrgId?: string } = {}) {
  const supplier = await mkUserOrg(`sup-${Math.floor(Math.random() * 1e9)}`, "Sup Org", "OWNER", "SUPPLIER");
  const agreement = await prisma.agreement.create({
    data: {
      orgId: actorOrgId,
      reference: `PT-TL-${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
      title: "Leak fixture",
      totalMinor: "100000000",
      buyerOrgId: actorOrgId,
      supplierOrgId: supplier.org.id,
      verifierOrgId: opts.verifierOrgId ?? null,
      createdById: creatorId,
      status: "FUNDED",
    },
  });
  const obligation = await prisma.obligation.create({
    data: { agreementId: agreement.id, key: "M1", ordinal: 1, title: "M1", allocationMinor: "100000000", status: "ON_HOLD", dependsOn: "[]", evidenceReq: "[]" },
  });
  return { agreement, obligation, supplier };
}

describe("agreementActivity tenant scoping (F2)", () => {
  it("returns only this agreement's events", async () => {
    const ownerA = await mkUserOrg("ownA", "Owner A Org");
    const ownerB = await mkUserOrg("ownB", "Owner B Org");
    const a = await mkAgreementWithObligation(ownerA.org.id, ownerA.user.id);
    const b = await mkAgreementWithObligation(ownerB.org.id, ownerB.user.id);

    await prisma.domainEvent.create({
      data: { topic: "settlement.confirmed", orgId: ownerA.org.id, aggregateType: "agreement", aggregateId: a.agreement.id, payload: JSON.stringify({ marker: "A-ONLY" }) },
    });
    await prisma.domainEvent.create({
      data: { topic: "settlement.confirmed", orgId: ownerB.org.id, aggregateType: "agreement", aggregateId: b.agreement.id, payload: JSON.stringify({ marker: "B-SECRET" }) },
    });

    const activity = await agreementActivity(a.agreement.id, ownerA.org.id);
    const markers = activity.events.map((e) => (e.payload as { marker?: string }).marker);
    expect(markers).toContain("A-ONLY");
    expect(markers).not.toContain("B-SECRET");
    expect(activity.events.every((e) => e.aggregateId === a.agreement.id)).toBe(true);
  });
});

describe("dispute resolution tenancy (F3)", () => {
  it("stranger org cannot resolve a dispute under review", async () => {
    const buyer = await mkUserOrg("disp-buyer", "Disp Buyer");
    const verifier = await mkUserOrg("disp-verifier", "Disp Verifier", "OWNER", "VERIFIER");
    const stranger = await mkUserOrg("disp-stranger", "Disp Stranger");
    const { agreement, obligation } = await mkAgreementWithObligation(buyer.org.id, buyer.user.id, { verifierOrgId: verifier.org.id });
    const dispute = await prisma.dispute.create({
      data: {
        agreementId: agreement.id, obligationId: obligation.id, openedByOrgId: buyer.org.id,
        reason: "NON_DELIVERY", detail: "Goods never arrived at site gate.", status: "UNDER_REVIEW",
        reviewerId: verifier.membership.id,
      },
    });
    await expect(
      resolveDispute(dispute.id, { outcome: "RELEASE", note: "attacker resolution" }, stranger.actor)
    ).rejects.toMatchObject({ code: "TENANT_ISOLATION" });
  });

  it("assignReviewer refuses agreements without a designated verifier", async () => {
    const buyer = await mkUserOrg("asg-buyer", "Asg Buyer");
    const anyone = await mkUserOrg("asg-any", "Asg Anyone", "OWNER", "VERIFIER");
    const { agreement, obligation } = await mkAgreementWithObligation(buyer.org.id, buyer.user.id);
    const dispute = await prisma.dispute.create({
      data: {
        agreementId: agreement.id, obligationId: obligation.id, openedByOrgId: buyer.org.id,
        reason: "OTHER", detail: "Needs independent review please.", status: "OPEN",
      },
    });
    await expect(assignReviewer(dispute.id, anyone.membership.id, anyone.actor)).rejects.toMatchObject({ code: "VERIFIER_NOT_DESIGNATED" });
  });
});

describe("evidence challenge tenancy (F3)", () => {
  it("stranger cannot resolve an evidence-only challenge", async () => {
    const buyer = await mkUserOrg("ch-buyer", "Ch Buyer");
    const stranger = await mkUserOrg("ch-stranger", "Ch Stranger");
    const { agreement, obligation } = await mkAgreementWithObligation(buyer.org.id, buyer.user.id);
    const evidence = await prisma.evidence.create({
      data: {
        obligationId: obligation.id, kind: "ATTESTATION", title: "Delivery note",
        content: "left at gate", contentHash: "0".repeat(64), issuerOrgId: buyer.org.id,
      },
    });
    const challenge = await prisma.challenge.create({
      data: { evidenceId: evidence.id, openedByOrgId: buyer.org.id, reason: "Serial numbers do not match the packing list." },
    });
    await expect(resolveChallenge(challenge.id, stranger.actor, false, "attacker withdraws")).rejects.toMatchObject({ code: "TENANT_ISOLATION" });
    void agreement;
  });
});

describe("eligibility IDOR (F12)", () => {
  it("stranger actor cannot read eligibility detail", async () => {
    const buyer = await mkUserOrg("el-buyer", "El Buyer");
    const stranger = await mkUserOrg("el-stranger", "El Stranger");
    const { obligation } = await mkAgreementWithObligation(buyer.org.id, buyer.user.id);
    await expect(evaluateReleaseEligibility(obligation.id, stranger.actor)).rejects.toMatchObject({ code: "TENANT_ISOLATION" });
  });
});
