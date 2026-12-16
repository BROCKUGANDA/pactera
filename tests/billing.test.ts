// Billing — trial state machine, refund eligibility window, Paystack
// webhook signature verification, plan pricing invariants.
// Pure logic only: no network, no database writes (Paystack HTTP is stubbed
// at the signature/config boundary, never called).

import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import {
  PLANS,
  TRIAL_DAYS,
  assertCanWrite,
  billingState,
  isRefundEligible,
  planPriceMinor,
  verifyPaystackSignature,
  type OrgBillingFields,
} from "@/server/domains/billing";
import { AppError } from "@/server/errors";

const NOW = new Date("2026-12-16T12:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000);

const trialing = (trialEndsAt: Date | null): OrgBillingFields => ({
  plan: "trial",
  subscriptionStatus: "trialing",
  trialEndsAt,
  currentPeriodEnd: null,
});
const active = (currentPeriodEnd: Date | null): OrgBillingFields => ({
  plan: "pro",
  subscriptionStatus: "active",
  trialEndsAt: null,
  currentPeriodEnd,
});

describe("billingState — trial", () => {
  it("writes freely inside the trial window and reports days remaining", () => {
    const s = billingState(trialing(days(5)), NOW);
    expect(s.canWrite).toBe(true);
    expect(s.expired).toBe(false);
    expect(s.trialDaysRemaining).toBe(5);
  });

  it("expires the moment the trial passes", () => {
    const s = billingState(trialing(days(-1)), NOW);
    expect(s.canWrite).toBe(false);
    expect(s.expired).toBe(true);
    expect(s.trialDaysRemaining).toBe(0);
  });

  it("legacy orgs without trialEndsAt are never cut off", () => {
    const s = billingState(trialing(null), NOW);
    expect(s.canWrite).toBe(true);
    expect(s.trialDaysRemaining).toBeNull();
  });

  it("trial length constant is 7 days", () => {
    expect(TRIAL_DAYS).toBe(7);
  });
});

describe("billingState — subscriptions", () => {
  it("active with future period end can write", () => {
    const s = billingState(active(days(20)), NOW);
    expect(s.canWrite).toBe(true);
    expect(s.daysUntilPeriodEnd).toBe(20);
  });

  it("active past period end cannot write (lapsed)", () => {
    const s = billingState(active(days(-2)), NOW);
    expect(s.canWrite).toBe(false);
    expect(s.expired).toBe(true);
  });

  it("comped active (null period end) never expires — demo/judge orgs", () => {
    const s = billingState(active(null), NOW);
    expect(s.canWrite).toBe(true);
    expect(s.expired).toBe(false);
  });

  it("refunded and past_due cannot write", () => {
    for (const status of ["refunded", "past_due", "cancelled"]) {
      const s = billingState({ plan: "pro", subscriptionStatus: status, trialEndsAt: null, currentPeriodEnd: days(10) }, NOW);
      expect(s.canWrite).toBe(false);
    }
  });
});

describe("assertCanWrite", () => {
  it("throws BILLING_REQUIRED (402) after trial expiry", () => {
    let caught: unknown;
    try {
      assertCanWrite(trialing(days(-1)));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe("BILLING_REQUIRED");
    expect((caught as AppError).status).toBe(402);
  });

  it("passes inside trial and for comped orgs", () => {
    expect(() => assertCanWrite(trialing(days(3)))).not.toThrow();
    expect(() => assertCanWrite(active(null))).not.toThrow();
  });
});

describe("refund eligibility", () => {
  const paid = { status: "success", refundStatus: null, createdAt: days(-3) };
  it("successful charge inside 14 days is refundable", () => {
    expect(isRefundEligible(paid, NOW)).toBe(true);
  });
  it("charge older than 14 days is not refundable", () => {
    expect(isRefundEligible({ ...paid, createdAt: days(-15) }, NOW)).toBe(false);
  });
  it("pending/failed and already-refunding payments are not refundable", () => {
    expect(isRefundEligible({ ...paid, status: "pending" }, NOW)).toBe(false);
    expect(isRefundEligible({ ...paid, refundStatus: "pending" }, NOW)).toBe(false);
  });
});

describe("Paystack webhook signature", () => {
  const secret = "sk_test_whsec_test";
  const body = JSON.stringify({ event: "charge.success", data: { reference: "ptr_x", amount: 1950000 } });
  const sign = (b: string) => createHmac("sha512", secret).update(b).digest("hex");

  it("accepts a valid HMAC-SHA512 signature", () => {
    expect(verifyPaystackSignature(body, sign(body), secret)).toBe(true);
  });
  it("rejects tampered bodies and wrong secrets", () => {
    expect(verifyPaystackSignature(body + " ", sign(body), secret)).toBe(false);
    expect(verifyPaystackSignature(body, sign(body), "sk_test_other")).toBe(false);
  });
  it("rejects missing signatures", () => {
    expect(verifyPaystackSignature(body, null, secret)).toBe(false);
    expect(verifyPaystackSignature(body, "", secret)).toBe(false);
  });
});

describe("plan pricing", () => {
  it("yearly costs 10x monthly (2 months free)", () => {
    for (const plan of ["starter", "pro"] as const) {
      expect(planPriceMinor(plan, "yearly")).toBe(planPriceMinor(plan, "monthly") * 10);
    }
  });
  it("prices are positive minor units", () => {
    for (const p of Object.values(PLANS)) {
      expect(p.monthlyMinor).toBeGreaterThan(0);
      expect(p.yearlyMinor).toBeGreaterThan(p.monthlyMinor);
    }
  });
});
