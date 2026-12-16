// F1/F4 regression tests — single-flight settlement execution under
// concurrency + segregation of duties on linked approvals.
// Executor and Stellar network reads are mocked: no real transactions.

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ releaseCalls: [] as string[] }));

vi.mock("@/server/stellar/executor", () => ({
  executorLabel: (e: string) => e,
  executorFor: () => ({
    kind: "native-escrow",
    available: true,
    release: async (req: { obligationKey: string; destination: string; amountMinor: string }) => {
      // No artificial delay: the single-flight guarantee is the DB CAS claim
      // (which precedes the executor), so exactly-one-winner is deterministic.
      mocks.releaseCalls.push(req.obligationKey);
      return {
        txHash: `fake-tx-${req.obligationKey}`,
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

vi.mock("@/server/stellar/network", () => ({
  provisionTestnetAccount: async (_ref: string) => ({
    address: "GTESTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    keyRef: _ref,
  }),
  getAccountBalance: async () => ({ availableMinor: "999999999999999", exists: true }),
  fetchTransactionStatus: async () => ({ found: true, successful: true, ledger: 123 }),
  fetchSorobanTransactionStatus: async () => ({ found: true, successful: true, ledger: 123 }),
  keypairForRef: () => {
    throw new Error("keypairForRef not used in these tests");
  },
}));

import { prisma } from "@/server/db";
import { executeRelease } from "@/server/domains/settlement";
import { mkReleaseFixture } from "./fixtures";

describe("settlement concurrency (F1)", () => {
  it("parallel executeRelease calls settle exactly once", async () => {
    mocks.releaseCalls.length = 0;
    const fx = await mkReleaseFixture({});
    const actor = fx.creator.actor;

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => executeRelease(fx.instructionId, actor))
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);
    for (const r of rejected) {
      if (r.status === "rejected") {
        const reason: unknown = r.reason;
        const code = reason && typeof reason === "object" && "code" in reason ? String(reason.code) : "";
        expect(["IDEMPOTENCY_REPLAY", "POLICY_DENIED"]).toContain(code);
      }
    }

    // Exactly one principal payment reached the executor (plus at most one FEE leg).
    expect(mocks.releaseCalls.filter((k) => k !== "FEE")).toHaveLength(1);

    const instruction = await prisma.paymentInstruction.findUnique({ where: { id: fx.instructionId } });
    expect(instruction?.status).toBe("CONFIRMED");

    const escrow = await prisma.escrowAccount.findUnique({ where: { agreementId: fx.agreementId } });
    expect(escrow?.releasedMinor).toBe(fx.allocationMinor);

    const approval = await prisma.approval.findUnique({ where: { id: fx.approvalId } });
    expect(approval?.status).toBe("CONSUMED");
  });
});

describe("segregation of duties (F4)", () => {
  it("rejects execution when the approver is the instruction creator", async () => {
    mocks.releaseCalls.length = 0;
    const fx = await mkReleaseFixture({ deciderIsCreator: true });
    await expect(executeRelease(fx.instructionId, fx.creator.actor)).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(mocks.releaseCalls).toHaveLength(0);
  });

  it("rejects execution when decider role does not satisfy requiredRole", async () => {
    mocks.releaseCalls.length = 0;
    const fx = await mkReleaseFixture({ deciderRole: "BUYER", requiredRole: "ADMIN" });
    await expect(executeRelease(fx.instructionId, fx.creator.actor)).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(mocks.releaseCalls).toHaveLength(0);
  });

  it("consumed approvals cannot be replayed", async () => {
    mocks.releaseCalls.length = 0;
    const fx = await mkReleaseFixture({});
    const first = await executeRelease(fx.instructionId, fx.creator.actor);
    expect(first.status).toBe("CONFIRMED");
    await expect(executeRelease(fx.instructionId, fx.creator.actor)).rejects.toMatchObject({ code: "IDEMPOTENCY_REPLAY" });
    expect(mocks.releaseCalls.filter((k) => k !== "FEE")).toHaveLength(1);
  });
});
