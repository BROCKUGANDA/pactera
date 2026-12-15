// Security & adversarial tests — tenant isolation, agent authority boundaries,
// idempotency, unauthorized refunds, invalid state transitions, audit chain
// tamper detection, webhook signature integrity.

import { describe, expect, it, beforeAll } from "vitest";
import { execSync } from "node:child_process";
import { prisma } from "@/server/db";
import { authorizeForOrg, hashPassword } from "@/server/auth";
import { AppError } from "@/server/errors";
import { hasPermission } from "@/server/rbac";
import { createFundingInstruction, ensureEscrow, executeRefund, authorizeRelease } from "@/server/domains/settlement";
import { evaluateAgentPolicy, registerAgent } from "@/server/domains/agents";
import { verifyAuditChain, audit } from "@/server/audit";
import { signWebhook } from "@/server/events";
import { hmacHex } from "@/server/crypto";
import { assertAcyclic } from "@/server/domains/agreements";
import { AGREEMENT_TRANSITIONS, PAYMENT_TRANSITIONS, canTransition } from "@/server/state-machines";
import { toMinor } from "@/lib/money";
import type { Actor } from "@/server/rbac";

async function mkActor(name: string, orgName: string, role: Actor["role"] = "OWNER"): Promise<Actor> {
  const user = await prisma.user.create({
    data: { email: `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@sec.test`, passwordHash: await hashPassword("test-password-123"), name },
  });
  const org = await prisma.organization.create({
    data: { name: orgName, slug: `${name}-org-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, kind: "BUYER" },
  });
  await prisma.membership.create({ data: { userId: user.id, orgId: org.id, role: role ?? "OWNER" } });
  return { type: "USER", id: user.id, orgId: org.id, role: role ?? "OWNER" };
}

beforeAll(async () => {
  // Fresh isolated DB per run — schema is pushed via `prisma db push` against
  // DATABASE_URL=file:./db/test.db in CI; locally the connection simply no-ops.
  execSync("rm -f db/test.db db/test.db-journal", { stdio: "ignore" });
});

describe("tenant isolation", () => {
  it("authorizeForOrg rejects non-members", async () => {
    const buyer = await mkActor("iso-buyer", "Iso Buyer Org");
    const stranger = await mkActor("iso-stranger", "Iso Stranger Org");
    // stranger has no membership in buyer's org → their session role resolution fails
    await expect(
      (async () => {
        // simulate a session that claims buyer's org but resolves membership for stranger
        const ctx = { sessionId: "s", userId: stranger.id, activeOrgId: buyer.orgId, memberships: [] as never[] };
        await authorizeForOrg(ctx as never, buyer.orgId);
      })()
    ).rejects.toMatchObject({ code: "TENANT_ISOLATION" });
  });

  it("settlement functions refuse cross-tenant agreements", async () => {
    const buyer = await mkActor("iso-buyer2", "Iso Buyer 2");
    const stranger = await mkActor("iso-stranger2", "Iso Stranger 2");
    const org = await prisma.organization.create({ data: { name: "Other", slug: `other-${Date.now()}`, kind: "BUYER" } });
    const agreement = await prisma.agreement.create({
      data: { orgId: buyer.orgId, reference: `PT-SEC-${Date.now()}`, title: "t", buyerOrgId: buyer.orgId, supplierOrgId: org.id, totalMinor: "100000000", createdById: buyer.id, status: "ACTIVE" },
    });
    await expect(ensureEscrow(agreement.id, stranger)).rejects.toMatchObject({ code: "TENANT_ISOLATION" });
    await expect(createFundingInstruction(agreement.id, stranger)).rejects.toMatchObject({ code: "TENANT_ISOLATION" });
    await expect(executeRefund(agreement.id, stranger)).rejects.toMatchObject({ code: "TENANT_ISOLATION" });
  });
});

describe("agent authority boundaries", () => {
  it("blocks operations outside permittedOperations — even above-threshold ones", async () => {
    const buyer = await mkActor("agent-owner", "Agent Owner Org");
    const agent = await registerAgent(
      {
        name: "sec agent",
        kind: "PROCUREMENT",
        policy: {
          maxTxAmountMinor: toMinor("500"),
          dailyBudgetMinor: toMinor("2000"),
          monthlyBudgetMinor: toMinor("20000"),
          approvedAssets: ["XLM"],
          approvedRecipients: [],
          permittedOperations: ["rfq.create", "supplier.search"],
          approvalThresholdMinor: toMinor("200"),
          requiresHumanApproval: true,
          expiresAt: null,
        },
      },
      buyer
    );
    // Out-of-policy operation with a huge amount: must be BLOCKED, never escalated.
    const decision = await evaluateAgentPolicy(agent.id, { operation: "settlement.release", amountMinor: toMinor("50000") });
    expect(decision.allowed).toBe(false);
    expect(decision.requiresHumanApproval).toBe(false);
    expect(decision.reasons.some((r) => r.includes("not in permittedOperations"))).toBe(true);
  });

  it("escalates (not blocks) permitted operations above the approval threshold", async () => {
    const buyer = await mkActor("agent-owner2", "Agent Owner 2");
    const agent = await registerAgent(
      {
        name: "esc agent",
        kind: "PROCUREMENT",
        policy: {
          maxTxAmountMinor: toMinor("1000"),
          dailyBudgetMinor: toMinor("5000"),
          monthlyBudgetMinor: toMinor("50000"),
          approvedAssets: ["XLM"],
          approvedRecipients: [],
          permittedOperations: ["rfq.create"],
          approvalThresholdMinor: toMinor("200"),
          requiresHumanApproval: true,
          expiresAt: null,
        },
      },
      buyer
    );
    const decision = await evaluateAgentPolicy(agent.id, { operation: "rfq.create", amountMinor: toMinor("300") });
    expect(decision.allowed).toBe(true);
    expect(decision.requiresHumanApproval).toBe(true);
  });

  it("enforces per-transaction limits and revoked/expired policies", async () => {
    const buyer = await mkActor("agent-owner3", "Agent Owner 3");
    const agent = await registerAgent(
      {
        name: "limit agent",
        kind: "TREASURY",
        policy: {
          maxTxAmountMinor: toMinor("100"),
          dailyBudgetMinor: toMinor("100"),
          monthlyBudgetMinor: toMinor("1000"),
          approvedAssets: ["XLM"],
          approvedRecipients: [],
          permittedOperations: ["treasury.observe"],
          approvalThresholdMinor: toMinor("50"),
          requiresHumanApproval: true,
          expiresAt: null,
        },
      },
      buyer
    );
    const over = await evaluateAgentPolicy(agent.id, { operation: "treasury.observe", amountMinor: toMinor("200") });
    expect(over.allowed).toBe(false);
    expect(over.reasons.some((r) => r.includes("per-transaction limit"))).toBe(true);

    await prisma.agent.update({ where: { id: agent.id }, data: { status: "REVOKED" } });
    const revoked = await evaluateAgentPolicy(agent.id, { operation: "treasury.observe" });
    expect(revoked.allowed).toBe(false);
    expect(revoked.reasons.some((r) => r.includes("REVOKED") || r.includes("revoked"))).toBe(true);
  });
});

describe("financial invariants", () => {
  it("funding requires an ACTIVE agreement and refuses duplicates (idempotency)", async () => {
    const buyer = await mkActor("inv-buyer", "Inv Buyer Org");
    const supplierOrg = await prisma.organization.create({ data: { name: "Inv Sup", slug: `inv-sup-${Date.now()}`, kind: "SUPPLIER" } });
    const agreement = await prisma.agreement.create({
      data: { orgId: buyer.orgId, reference: `PT-INV-${Date.now()}`, title: "t", buyerOrgId: buyer.orgId, supplierOrgId: supplierOrg.id, totalMinor: "100000000", createdById: buyer.id, status: "DRAFT" },
    });
    // Funding a DRAFT agreement is invalid.
    await expect(createFundingInstruction(agreement.id, buyer)).rejects.toMatchObject({ code: "STATE_TRANSITION_INVALID" });

    await prisma.agreement.update({ where: { id: agreement.id }, data: { status: "ACTIVE" } });
    const escrow = await prisma.escrowAccount.create({
      data: { agreementId: agreement.id, address: `G${"A".repeat(54)}${Date.now() % 10}`, executor: "native-escrow", keyRef: "none" },
    });
    await createFundingInstruction(agreement.id, buyer);
    // Duplicate funding instruction (same idempotency key) is refused.
    await expect(createFundingInstruction(agreement.id, buyer)).rejects.toMatchObject({ code: "IDEMPOTENCY_REPLAY" });
    const _ = escrow;
  });

  it("refund without an approved REFUND authorization is denied", async () => {
    const buyer = await mkActor("ref-buyer", "Ref Buyer Org");
    const supplierOrg = await prisma.organization.create({ data: { name: "Ref Sup", slug: `ref-sup-${Date.now()}`, kind: "SUPPLIER" } });
    const agreement = await prisma.agreement.create({
      data: { orgId: buyer.orgId, reference: `PT-REF-${Date.now()}`, title: "t", buyerOrgId: buyer.orgId, supplierOrgId: supplierOrg.id, totalMinor: "100000000", createdById: buyer.id, status: "FUNDED" },
      include: { escrow: true },
    });
    await prisma.escrowAccount.create({
      data: { agreementId: agreement.id, address: `G${"B".repeat(54)}${Date.now() % 10}`, executor: "native-escrow", keyRef: "none", fundedMinor: "100000000", status: "FUNDED" },
    });
    await expect(executeRefund(agreement.id, buyer)).rejects.toMatchObject({ code: "POLICY_DENIED" });
  });

  it("authorizeRelease refuses unverified obligations", async () => {
    const buyer = await mkActor("rel-buyer", "Rel Buyer Org");
    const supplierOrg = await prisma.organization.create({ data: { name: "Rel Sup", slug: `rel-sup-${Date.now()}`, kind: "SUPPLIER" } });
    const agreement = await prisma.agreement.create({
      data: { orgId: buyer.orgId, reference: `PT-REL-${Date.now()}`, title: "t", buyerOrgId: buyer.orgId, supplierOrgId: supplierOrg.id, totalMinor: "100000000", createdById: buyer.id, status: "FUNDED" },
    });
    const obligation = await prisma.obligation.create({
      data: { agreementId: agreement.id, key: "M1", ordinal: 1, title: "M1", allocationMinor: "100000000", status: "EVIDENCE_SUBMITTED", dependsOn: "[]", evidenceReq: "[]" },
    });
    await expect(authorizeRelease(obligation.id, buyer)).rejects.toMatchObject({ code: "SETTLEMENT_INELIGIBLE" });
  });
});

describe("obligation graph integrity", () => {
  it("rejects dependency cycles and unknown dependencies", () => {
    expect(() =>
      assertAcyclic([
        { key: "A", dependsOn: ["B"] },
        { key: "B", dependsOn: ["A"] },
      ])
    ).toThrow(/cycle/i);
    expect(() => assertAcyclic([{ key: "A", dependsOn: ["GHOST"] }])).toThrow(/unknown/i);
    expect(() =>
      assertAcyclic([
        { key: "A", dependsOn: ["B"] },
        { key: "B", dependsOn: [] },
      ])
    ).not.toThrow();
  });
});

describe("state machines", () => {
  it("permits only the documented transitions", () => {
    expect(canTransition(AGREEMENT_TRANSITIONS, "ACTIVE", "fund")).toBe(true);
    expect(canTransition(AGREEMENT_TRANSITIONS, "DRAFT", "fund")).toBe(false);
    expect(canTransition(AGREEMENT_TRANSITIONS, "COMPLETED", "fund")).toBe(false);
    expect(canTransition(PAYMENT_TRANSITIONS, "CREATED", "submit")).toBe(false); // must be authorized first
    expect(canTransition(PAYMENT_TRANSITIONS, "AUTHORIZED", "submit")).toBe(true);
    expect(canTransition(PAYMENT_TRANSITIONS, "CONFIRMED", "submit")).toBe(false);
  });

  it("documents approval gates on consequential transitions", () => {
    expect(AGREEMENT_TRANSITIONS.fund.requiresApproval).toBe("FUNDING");
    expect(AGREEMENT_TRANSITIONS.cancel.requiresApproval).toBe("CANCELLATION");
  });
});

describe("audit chain", () => {
  it("verifies intact and detects tampering", async () => {
    // Deterministic scope: tests run against a persistent dev DB, so rebuild
    // a fresh chain for this test (test-only operation).
    await prisma.auditLog.deleteMany({});
    const actor: Actor = { type: "SYSTEM", id: "test", orgId: "" };
    await audit({ actor, action: "chain.test.1", resourceType: "test" });
    await audit({ actor, action: "chain.test.2", resourceType: "test" });
    const intact = await verifyAuditChain();
    expect(intact.intact).toBe(true);
    expect(intact.checked).toBe(2);

    // Tamper: mutate an entry's action without recomputing the hash.
    const row = await prisma.auditLog.findFirst({ where: { action: "chain.test.1" } });
    await prisma.auditLog.update({ where: { id: row!.id }, data: { action: "chain.test.TAMPERED" } });
    const broken = await verifyAuditChain();
    expect(broken.intact).toBe(false);
    expect(broken.brokenAtSeq).toBe(row!.seq);
  });
});

describe("webhook signatures", () => {
  it("signs payloads deterministically and detects mismatch", () => {
    const secret = "whsec_test";
    const ts = "1700000000";
    const body = JSON.stringify({ topic: "test" });
    const sig = signWebhook(secret, body, ts);
    expect(sig).toBe(hmacHex(secret, `${ts}.${body}`));
    expect(signWebhook("whsec_other", body, ts)).not.toBe(sig);
    expect(signWebhook(secret, body + "x", ts)).not.toBe(sig);
  });
});

describe("RBAC matrix", () => {
  it("grants financial authority only to intended roles", () => {
    expect(hasPermission("OWNER", "settlement.release")).toBe(true);
    expect(hasPermission("BUYER", "settlement.release")).toBe(true);
    expect(hasPermission("SUPPLIER", "settlement.release")).toBe(false);
    expect(hasPermission("AGENT", "settlement.release")).toBe(false);
    expect(hasPermission("AGENT", "agent.admin")).toBe(false);
    expect(hasPermission("VERIFIER", "evidence.verify")).toBe(true);
    expect(hasPermission("SUPPLIER", "evidence.verify")).toBe(false);
    expect(hasPermission("DEVELOPER", "settlement.fund")).toBe(false);
  });
});
