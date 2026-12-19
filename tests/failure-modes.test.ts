// §13 failure-mode / chaos-injection coverage:
// insufficient funds, executor submission failure + recovery, delayed
// confirmation (no double-execution), RPC outage during polling, expired
// agreement, external adapter outage, duplicate webhook scheduling and
// single-dispatch claiming under concurrent workers.
// Executor and Stellar network reads are mocked: no real transactions.

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  releaseCalls: [] as string[],
  releaseShouldFail: false,
  balanceMinor: "999999999999999",
  txFound: true,
  txSuccessful: true,
  txShouldThrow: false,
}));

vi.mock("@/server/stellar/executor", () => ({
  executorLabel: (e: string) => e,
  executorFor: () => ({
    kind: "native-escrow",
    available: true,
    release: async (req: { obligationKey: string; destination: string; amountMinor: string }) => {
      if (mocks.releaseShouldFail) throw new Error("SIMULATED_SUBMISSION_FAILURE");
      mocks.releaseCalls.push(req.obligationKey);
      return {
        txHash: `fake-tx-${req.obligationKey}-${mocks.releaseCalls.length}`,
        ledger: 123,
        from: "GSOURCEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        to: req.destination,
        amountMinor: req.amountMinor,
        executor: "native-escrow" as const,
      };
    },
    refund: async (req: { destination: string; amountMinor: string }) => ({
      txHash: "fake-refund-tx",
      ledger: 124,
      from: "GSOURCEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      to: req.destination,
      amountMinor: req.amountMinor,
      executor: "native-escrow" as const,
    }),
    health: async () => ({ ok: true, latencyMs: 1, detail: "mock" }),
  }),
  sorobanRail: () => {
    throw new Error("soroban rail not used in these tests");
  },
  nativeExecutor: {},
  sorobanExecutor: {},
  stroopsToXlm: (s: string) => s,
  activeExecutor: () => ({}),
  operatorKeypair: () => {
    throw new Error("operator key not used in these tests");
  },
}));

// The webhook SSRF guard resolves hostnames: pin it to a public IP so the
// delivery tests never depend on real DNS/network availability.
vi.mock("node:dns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns")>();
  const mocked = {
    ...actual,
    promises: { ...actual.promises, lookup: async () => [{ address: "93.184.216.34", family: 4 }] },
  };
  // Default-import interop (`import dns from "node:dns"`) reads `.default`.
  return { ...mocked, default: mocked };
});

vi.mock("@/server/stellar/network", () => ({
  provisionTestnetAccount: async (ref: string) => ({ address: "GTESTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", keyRef: ref }),
  getAccountBalance: async () => ({ availableMinor: mocks.balanceMinor, exists: true }),
  fetchTransactionStatus: async () => {
    if (mocks.txShouldThrow) throw new Error("Horizon unavailable (injected)");
    return { found: mocks.txFound, successful: mocks.txSuccessful, ledger: 123 };
  },
  fetchSorobanTransactionStatus: async () => {
    if (mocks.txShouldThrow) throw new Error("Soroban RPC unavailable (injected)");
    return { found: mocks.txFound, successful: mocks.txSuccessful, ledger: 123 };
  },
  keypairForRef: () => {
    throw new Error("keypairForRef not used in these tests");
  },
}));

import { prisma } from "@/server/db";
import { executeFunding, executeRelease, evaluateReleaseEligibility, pollInstructionConfirmation } from "@/server/domains/settlement";
import { deliverPendingWebhooks } from "@/server/domains/network";
import { deliverEvent } from "@/server/events";
import { callAdapter } from "@/server/domains/network";
import { mkReleaseFixture, mkUserOrg, uniqueAddress } from "./fixtures";

const rand = () => `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;

/** Buyer org with a CREATED FUND instruction + APPROVED authorization. */
async function mkFundingFixture(opts: { expiryAt?: Date | null } = {}) {
  const tag = rand();
  const creator = await mkUserOrg(`fundcreator${tag}`, "Fund Creator Org", "OWNER");
  const approver = await mkUserOrg(`fundapprover${tag}`, "Fund Approver Org", "ADMIN");
  const membership = await prisma.membership.create({
    data: { userId: approver.user.id, orgId: creator.org.id, role: "ADMIN" },
  });
  await prisma.treasuryAccount.create({
    data: { orgId: creator.org.id, address: uniqueAddress(), label: "Operations treasury", kind: "OPERATIONS", keyRef: "buyer-treasury-key", isPlatformCustodial: true },
  });
  // Fee destination must exist (SETTLEMENT_FEE_BPS default 25).
  const feeTreasury = await prisma.treasuryAccount.findFirst({ where: { label: "Platform fee treasury" } });
  if (!feeTreasury) {
    await prisma.treasuryAccount.create({
      data: { orgId: creator.org.id, address: uniqueAddress(), label: "Platform fee treasury", kind: "OPERATIONS", keyRef: "fee-key", isPlatformCustodial: true },
    });
  }
  const supplier = await mkUserOrg(`fundsupplier${tag}`, "Fund Supplier Org", "OWNER", "SUPPLIER");
  const agreement = await prisma.agreement.create({
    data: {
      orgId: creator.org.id,
      reference: `PT-FM-${tag}`,
      title: "Failure-mode funding agreement",
      totalMinor: "1000000000",
      buyerOrgId: creator.org.id,
      supplierOrgId: supplier.org.id,
      createdById: creator.user.id,
      status: "ACTIVE",
      expiryAt: opts.expiryAt ?? null,
    },
  });
  await prisma.escrowAccount.create({
    data: { agreementId: agreement.id, address: uniqueAddress(), executor: "native-escrow", keyRef: "escrow-key", status: "PROVISIONED", fundedMinor: "0", releasedMinor: "0", refundedMinor: "0" },
  });
  const approval = await prisma.approval.create({
    data: {
      orgId: creator.org.id, kind: "FUNDING", objectRef: agreement.id, summary: "Fixture funding approval",
      requiredRole: "ADMIN", status: "APPROVED", decidedById: membership.id, decidedAt: new Date(), createdById: creator.user.id,
    },
  });
  const instruction = await prisma.paymentInstruction.create({
    data: {
      orgId: creator.org.id, agreementId: agreement.id, direction: "FUND", amountMinor: "1000000000",
      assetCode: "XLM", idempotencyKey: `fund_${agreement.id}`, status: "CREATED",
      authorizationId: approval.id, createdById: creator.user.id,
    },
  });
  return { creator, agreement, approval, instruction };
}

describe("failure injection: settlement", () => {
  it("insufficient funds fails the pre-flight before submission and leaves the instruction retryable", async () => {
    mocks.releaseCalls.length = 0;
    mocks.balanceMinor = "1";
    const fx = await mkFundingFixture();
    await expect(executeFunding(fx.agreement.id, fx.creator.actor)).rejects.toMatchObject({ code: "INSUFFICIENT_FUNDS" });
    expect(mocks.releaseCalls).toHaveLength(0);
    const instruction = await prisma.paymentInstruction.findUnique({ where: { id: fx.instruction.id } });
    expect(instruction?.status).toBe("CREATED");
    mocks.balanceMinor = "999999999999999";
  });

  it("executor submission failure marks the instruction FAILED; recovery requires fresh authorization", async () => {
    mocks.releaseCalls.length = 0;
    mocks.releaseShouldFail = true;
    const fx = await mkFundingFixture();
    await expect(executeFunding(fx.agreement.id, fx.creator.actor)).rejects.toThrow("SIMULATED_SUBMISSION_FAILURE");
    expect((await prisma.paymentInstruction.findUnique({ where: { id: fx.instruction.id } }))?.status).toBe("FAILED");

    // Safety invariant: the consumed approval cannot be silently replayed for a retry.
    mocks.releaseShouldFail = false;
    await expect(executeFunding(fx.agreement.id, fx.creator.actor)).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(mocks.releaseCalls.filter((k) => k !== "FEE")).toHaveLength(0);

    // Recovery path: a human re-authorizes with a new approval, then the retry settles.
    const membership = await prisma.membership.findFirst({ where: { orgId: fx.creator.org.id, role: "ADMIN" } });
    const reapproval = await prisma.approval.create({
      data: {
        orgId: fx.creator.org.id, kind: "FUNDING", objectRef: fx.agreement.id, summary: "Re-authorization after failed submission",
        requiredRole: "ADMIN", status: "APPROVED", decidedById: membership!.id, decidedAt: new Date(), createdById: fx.creator.user.id,
      },
    });
    await prisma.paymentInstruction.update({ where: { id: fx.instruction.id }, data: { authorizationId: reapproval.id } });
    const result = await executeFunding(fx.agreement.id, fx.creator.actor);
    expect(result.status).toBe("CONFIRMED");
    expect((await prisma.paymentInstruction.findUnique({ where: { id: fx.instruction.id } }))?.status).toBe("CONFIRMED");
  });

  it("a SUBMITTED instruction is polled, never re-executed (delayed confirmation)", async () => {
    mocks.releaseCalls.length = 0;
    const fx = await mkReleaseFixture({});
    await prisma.paymentInstruction.update({ where: { id: fx.instructionId }, data: { status: "SUBMITTED", txHash: "fake-pending-tx" } });

    mocks.txFound = false;
    const first = await executeRelease(fx.instructionId, fx.creator.actor);
    expect(first.status).toBe("SUBMITTED");
    expect(mocks.releaseCalls.filter((k) => k !== "FEE")).toHaveLength(0);

    mocks.txFound = true;
    const second = await executeRelease(fx.instructionId, fx.creator.actor);
    expect(second.status).toBe("CONFIRMED");
    // Confirmation came from polling, not a new principal submission (only the fee leg may run).
    expect(mocks.releaseCalls.filter((k) => k !== "FEE")).toHaveLength(0);
  });

  it("RPC outage during polling keeps the instruction SUBMITTED (timeout is never failure)", async () => {
    const fx = await mkReleaseFixture({});
    await prisma.paymentInstruction.update({ where: { id: fx.instructionId }, data: { status: "SUBMITTED", txHash: "fake-outage-tx" } });
    mocks.txShouldThrow = true;
    const polled = await pollInstructionConfirmation(fx.instructionId);
    expect(polled.status).toBe("SUBMITTED");
    mocks.txShouldThrow = false;
  });

  it("expired agreements refuse new funding and make releases ineligible", async () => {
    mocks.releaseCalls.length = 0;
    const fx = await mkFundingFixture({ expiryAt: new Date(Date.now() - 86_400_000) });
    await expect(executeFunding(fx.agreement.id, fx.creator.actor)).rejects.toMatchObject({ code: "STATE_TRANSITION_INVALID" });
    expect(mocks.releaseCalls).toHaveLength(0);

    const rel = await mkReleaseFixture({});
    await prisma.agreement.update({ where: { id: rel.agreementId }, data: { expiryAt: new Date(Date.now() - 86_400_000) } });
    const eligibility = await evaluateReleaseEligibility(rel.obligationId);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.checks.find((c) => c.name === "agreement_not_expired")?.passed).toBe(false);
  });
});

describe("failure injection: external adapters", () => {
  it("adapter outage surfaces a typed INTEGRATION_UNAVAILABLE error, never simulated data", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("ECONNREFUSED (injected)"))));
    try {
      await expect(callAdapter("ORACLE", "/price/XLM")).rejects.toMatchObject({ code: "INTEGRATION_UNAVAILABLE" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("failure injection: webhook delivery", () => {
  /** The suites share one SQLite file: exclude deliveries from other tests. */
  async function parkOtherDeliveries(keepIds: string[]) {
    await prisma.webhookDelivery.updateMany({
      where: { status: { in: ["PENDING", "SENDING"] }, id: { notIn: keepIds } },
      data: { status: "FAILED" },
    });
  }

  async function mkEndpointWithEvent() {
    const org = await mkUserOrg(`wh${rand()}`, "Webhook Org", "OWNER");
    const endpoint = await prisma.webhookEndpoint.create({
      data: { orgId: org.org.id, url: "https://hooks.example.com/pacterra", secretHash: "s".repeat(64), events: '["*"]' },
    });
    const event = await prisma.domainEvent.create({
      data: { topic: "agreement.created", orgId: org.org.id, aggregateType: "agreement", aggregateId: "agg-1", payload: "{}", correlationId: "corr-1" },
    });
    return { org, endpoint, event };
  }

  it("replaying event delivery schedules exactly one webhook per endpoint", async () => {
    const { endpoint, event } = await mkEndpointWithEvent();
    await deliverEvent(event.id);
    await deliverEvent(event.id); // relay retry / duplicate worker
    const deliveries = await prisma.webhookDelivery.findMany({ where: { endpointId: endpoint.id } });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].eventId).toBe(event.id);
  });

  it("concurrent workers dispatch a pending delivery exactly once", async () => {
    const { endpoint, event } = await mkEndpointWithEvent();
    const delivery = await prisma.webhookDelivery.create({
      data: { endpointId: endpoint.id, eventId: event.id, event: event.topic, payload: '{"ok":true}' },
    });
    await parkOtherDeliveries([delivery.id]);
    let sends = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      sends++;
      await new Promise((r) => setTimeout(r, 50)); // widen the race window
      return { ok: true, status: 200 } as Response;
    }));
    try {
      await Promise.all([deliverPendingWebhooks(10), deliverPendingWebhooks(10)]);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sends).toBe(1);
    expect((await prisma.webhookDelivery.findUnique({ where: { id: delivery.id } }))?.status).toBe("DELIVERED");
  });

  it("reclaims deliveries abandoned by an interrupted worker", async () => {
    const { endpoint, event } = await mkEndpointWithEvent();
    const delivery = await prisma.webhookDelivery.create({
      data: {
        endpointId: endpoint.id, eventId: event.id, event: event.topic, payload: "{}",
        status: "SENDING", lastAttemptAt: new Date(Date.now() - 10 * 60_000),
      },
    });
    await parkOtherDeliveries([delivery.id]);
    let sends = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      sends++;
      return { ok: true, status: 200 } as Response;
    }));
    try {
      await deliverPendingWebhooks(10);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sends).toBe(1);
    expect((await prisma.webhookDelivery.findUnique({ where: { id: delivery.id } }))?.status).toBe("DELIVERED");
  });
});
