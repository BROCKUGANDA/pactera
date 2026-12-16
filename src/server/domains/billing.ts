// ─────────────────────────────────────────────────────────────────────────────
// Commercialization — 7-day free trial, Paystack subscriptions, refunds.
//
// Trial: every self-serve organization starts with TRIAL_DAYS of full access.
// After expiry (without an active subscription) write operations are refused
// with BILLING_REQUIRED (402); reads and the billing surface stay open so the
// user can upgrade. Seeded demo organizations are comped (subscriptionStatus
// "active" with no currentPeriodEnd) — judges never hit the paywall on demos.
//
// Money path: Paystack hosted checkout (initialize → authorization_url),
// activation only after server-side verify (callback) or signed webhook —
// never on client assertion. Refunds are admin-initiated via the Paystack
// refund API within REFUND_WINDOW_DAYS of the original charge.
// ─────────────────────────────────────────────────────────────────────────────

import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { env } from "@/server/config";
import { randomToken } from "@/server/crypto";
import type { Actor } from "@/server/rbac";
import { notifyEmail, notifyOrgAdmins } from "@/server/email/dispatch";

function fmtMoney(amountMinor: number, currency: string): string {
  const major = amountMinor / 100;
  const prefix = currency === "USD" ? "$" : currency === "NGN" ? "₦" : `${currency} `;
  return `${prefix}${major.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const TRIAL_DAYS = 7;
export const REFUND_WINDOW_DAYS = 14;

export type PlanId = "starter" | "pro";
export type BillingCycle = "monthly" | "yearly";

export const PLANS: Record<
  PlanId,
  {
    name: string;
    monthlyMinor: number;
    yearlyMinor: number;
    tagline: string;
    features: string[];
  }
> = {
  starter: {
    name: "Starter",
    monthlyMinor: 2_900, // $29.00
    yearlyMinor: 29_000, // $290.00 (2 months free)
    tagline: "For small teams running their first programmable agreements",
    features: [
      "Full Agreement Studio + Obligation Graph",
      "Proof Network (evidence bundles & verification)",
      "Soroban escrow settlement (testnet)",
      "2 agent workspaces with policy guardrails",
      "Email support",
    ],
  },
  pro: {
    name: "Pro",
    monthlyMinor: 7_900, // $79.00
    yearlyMinor: 79_000, // $790.00 (2 months free)
    tagline: "For organizations settling real volume with autonomous agents",
    features: [
      "Everything in Starter",
      "Unlimited agreements, evidence bundles & agents",
      "x402 / MPP paid-data rails + AgentOS purchases",
      "Treasury intelligence & reconciliation reporting",
      "Priority support + onboarding",
    ],
  },
};

export function planPriceMinor(plan: PlanId, cycle: BillingCycle): number {
  return cycle === "monthly" ? PLANS[plan].monthlyMinor : PLANS[plan].yearlyMinor;
}

export function periodDaysForCycle(cycle: BillingCycle): number {
  return cycle === "monthly" ? 30 : 365;
}

// ── Pure billing-state logic (unit-tested) ───────────────────────────────────

export interface OrgBillingFields {
  plan: string;
  subscriptionStatus: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
}

export interface BillingState {
  canWrite: boolean;
  expired: boolean;
  trialDaysRemaining: number | null;
  daysUntilPeriodEnd: number | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function billingState(fields: OrgBillingFields, now: Date = new Date()): BillingState {
  if (fields.subscriptionStatus === "active") {
    // currentPeriodEnd null = comped/lifetime (seeded demo orgs) — never expires.
    if (!fields.currentPeriodEnd) {
      return { canWrite: true, expired: false, trialDaysRemaining: null, daysUntilPeriodEnd: null };
    }
    const days = Math.ceil((fields.currentPeriodEnd.getTime() - now.getTime()) / DAY_MS);
    return { canWrite: days > 0, expired: days <= 0, trialDaysRemaining: null, daysUntilPeriodEnd: days };
  }
  if (fields.subscriptionStatus === "trialing") {
    if (!fields.trialEndsAt) {
      // Legacy orgs created before trials existed: no end date = no cutoff.
      return { canWrite: true, expired: false, trialDaysRemaining: null, daysUntilPeriodEnd: null };
    }
    const days = Math.ceil((fields.trialEndsAt.getTime() - now.getTime()) / DAY_MS);
    return { canWrite: days > 0, expired: days <= 0, trialDaysRemaining: Math.max(days, 0), daysUntilPeriodEnd: null };
  }
  // past_due | cancelled | refunded
  return { canWrite: false, expired: true, trialDaysRemaining: 0, daysUntilPeriodEnd: null };
}

export function assertCanWrite(fields: OrgBillingFields): void {
  if (!billingState(fields).canWrite) {
    throw new AppError(
      "BILLING_REQUIRED",
      "Your 7-day free trial has ended. Upgrade on the Billing page to keep creating and settling agreements — your data remains readable."
    );
  }
}

export interface RefundablePayment {
  status: string;
  refundStatus: string | null;
  createdAt: Date;
}

export function isRefundEligible(payment: RefundablePayment, now: Date = new Date()): boolean {
  if (payment.status !== "success") return false;
  if (payment.refundStatus) return false;
  return now.getTime() - payment.createdAt.getTime() <= REFUND_WINDOW_DAYS * DAY_MS;
}

// ── Paystack client ──────────────────────────────────────────────────────────

export function paystackConfigured(): boolean {
  return env.PAYSTACK_SECRET_KEY.length >= 10;
}

function assertPaystackConfigured(): void {
  if (!paystackConfigured()) {
    throw new AppError(
      "INTEGRATION_UNAVAILABLE",
      "Billing is not configured in this deployment (PAYSTACK_SECRET_KEY unset). Trial access remains available."
    );
  }
}

export function verifyPaystackSignature(rawBody: string | Buffer, signature: string | null, secret: string): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac("sha512", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

interface PaystackTxShape {
  status: boolean;
  data?: {
    id?: number;
    status?: string;
    reference?: string;
    amount?: number;
    currency?: string;
    gateway_response?: string;
    message?: string;
    authorization_url?: string;
  };
  message?: string;
}

async function paystackRequest<T extends PaystackTxShape>(path: string, init: { method: string; body?: unknown }): Promise<T> {
  assertPaystackConfigured();
  let res: Response;
  try {
    res = await fetch(`https://api.paystack.co${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
        "Content-Type": "application/json",
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new AppError("INTEGRATION_UNAVAILABLE", "Paystack API unreachable", err instanceof Error ? err.message : err);
  }
  const json = (await res.json().catch(() => null)) as T | null;
  if (!res.ok || !json?.status) {
    throw new AppError(
      "INTEGRATION_UNAVAILABLE",
      "Paystack request failed",
      { status: res.status, message: json?.message ?? "unknown upstream error" }
    );
  }
  return json;
}

export async function initializeCheckout(input: {
  orgId: string;
  email: string;
  plan: PlanId;
  cycle: BillingCycle;
}): Promise<{ paymentId: string; reference: string; authorizationUrl: string }> {
  assertPaystackConfigured();
  const amountMinor = planPriceMinor(input.plan, input.cycle);
  const reference = `pacterra_${input.orgId.slice(0, 6)}_${Date.now().toString(36)}_${randomToken(8).toLowerCase()}`;
  const payment = await prisma.subscriptionPayment.create({
    data: {
      orgId: input.orgId,
      email: input.email,
      plan: input.plan,
      cycle: input.cycle,
      amountMinor,
      currency: env.PAYSTACK_CURRENCY,
      reference,
      status: "pending",
    },
  });
  const callbackUrl = `${env.APP_URL.replace(/\/$/, "")}/billing`;
  const init = await paystackRequest<PaystackTxShape>("/transaction/initialize", {
    method: "POST",
    body: {
      email: input.email,
      amount: amountMinor,
      currency: env.PAYSTACK_CURRENCY,
      reference,
      callback_url: callbackUrl,
      metadata: { orgId: input.orgId, paymentId: payment.id, plan: input.plan, cycle: input.cycle },
    },
  });
  if (!init.data?.authorization_url) {
    throw new AppError("INTEGRATION_UNAVAILABLE", "Paystack did not return a checkout URL");
  }
  return { paymentId: payment.id, reference, authorizationUrl: init.data.authorization_url };
}

export async function verifyTransaction(reference: string): Promise<NonNullable<PaystackTxShape["data"]>> {
  const res = await paystackRequest<PaystackTxShape>(`/transaction/verify/${encodeURIComponent(reference)}`, { method: "GET" });
  if (!res.data) throw new AppError("INTEGRATION_UNAVAILABLE", "Paystack verify returned no transaction data");
  return res.data;
}

export async function requestPaystackRefund(reference: string): Promise<{ refundReference: string }> {
  const res = await paystackRequest<PaystackTxShape>("/refund", {
    method: "POST",
    body: { transaction: reference },
  });
  // Paystack refund response carries the refund reference under data.reference in newer API versions;
  // fall back to our own tracking reference when absent.
  return { refundReference: res.data?.reference ?? `refund_${reference}` };
}

// ── Activation / refund workflows ────────────────────────────────────────────

async function activateSubscription(
  paymentId: string,
  paystackId: number | undefined,
  actor: Actor,
  ip?: string
): Promise<{ alreadyActive: boolean }> {
  return prisma.$transaction(async (tx) => {
    const payment = await tx.subscriptionPayment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new AppError("NOT_FOUND", "Payment not found");
    if (payment.status === "success") return { alreadyActive: true };
    if (payment.status === "refunded") throw new AppError("CONFLICT", "Payment was refunded and cannot activate a subscription");

    const org = await tx.organization.findUnique({
      where: { id: payment.orgId },
      select: { currentPeriodEnd: true, subscriptionStatus: true },
    });
    if (!org) throw new AppError("NOT_FOUND", "Organization not found");

    const now = new Date();
    // Extend from the later of now / current period end so renewals never lose paid days.
    const base = org.currentPeriodEnd && org.currentPeriodEnd > now ? org.currentPeriodEnd : now;
    const periodEnd = new Date(base.getTime() + periodDaysForCycle(payment.cycle as BillingCycle) * DAY_MS);

    await tx.subscriptionPayment.update({
      where: { id: paymentId },
      data: { status: "success", paystackId: paystackId ?? payment.paystackId },
    });
    await tx.organization.update({
      where: { id: payment.orgId },
      data: { plan: payment.plan, subscriptionStatus: "active", currentPeriodEnd: periodEnd },
    });
    await audit({
      orgId: payment.orgId,
      actor,
      action: "billing.subscription_activated",
      resourceType: "subscription_payment",
      resourceId: paymentId,
      after: { plan: payment.plan, cycle: payment.cycle, amountMinor: payment.amountMinor, currency: payment.currency },
      ip,
    });
    return { alreadyActive: false };
  });
}

async function notifyActivated(paymentId: string): Promise<void> {
  const payment = await prisma.subscriptionPayment.findUnique({ where: { id: paymentId } });
  if (!payment) return;
  const org = await prisma.organization.findUnique({
    where: { id: payment.orgId },
    select: { name: true, currentPeriodEnd: true },
  });
  const data = {
    orgName: org?.name ?? "your workspace",
    plan: payment.plan,
    cycle: payment.cycle,
    amount: fmtMoney(payment.amountMinor, payment.currency),
    reference: payment.reference,
    periodEndsAt: org?.currentPeriodEnd?.toISOString().slice(0, 10) ?? "—",
  };
  await notifyOrgAdmins(payment.orgId, "billing.activated", data);
  await notifyEmail(payment.email, "billing.activated", data, payment.orgId);
}

export async function verifyAndActivate(reference: string, actor: Actor, ip?: string): Promise<{ plan: string; alreadyActive: boolean }> {
  const payment = await prisma.subscriptionPayment.findUnique({ where: { reference } });
  if (!payment) throw new AppError("NOT_FOUND", "Unknown payment reference");
  if (payment.status === "success") return { plan: payment.plan, alreadyActive: true };

  const tx = await verifyTransaction(reference);
  if (tx.status !== "success") {
    await prisma.subscriptionPayment.update({ where: { id: payment.id }, data: { status: "failed", paystackId: tx.id } });
    throw new AppError("STATE_TRANSITION_INVALID", `Paystack transaction is ${tx.status ?? "unknown"} — subscription not activated`);
  }
  if (tx.amount !== payment.amountMinor || (tx.currency && tx.currency !== payment.currency)) {
    throw new AppError("ESCROW_MISMATCH", "Paystack amount/currency does not match the recorded invoice — refusing activation");
  }
  const { alreadyActive } = await activateSubscription(payment.id, tx.id, actor, ip);
  if (!alreadyActive) void notifyActivated(payment.id).catch(() => undefined);
  return { plan: payment.plan, alreadyActive };
}

/** Webhook entry (signature already verified by the route). Idempotent by reference. */
export async function handlePaystackWebhook(event: {
  event: string;
  reference?: string;
  paystackId?: number;
  amountMinor?: number;
  actor: Actor;
}): Promise<{ handled: boolean; reason: string }> {
  const reference = event.reference;
  if (!reference) return { handled: false, reason: "no reference in event" };
  const payment = await prisma.subscriptionPayment.findUnique({ where: { reference } });
  if (!payment) return { handled: false, reason: "unknown reference" };

  if (event.event === "charge.success") {
    if (event.amountMinor !== undefined && event.amountMinor !== payment.amountMinor) {
      return { handled: false, reason: "amount mismatch — manual review required" };
    }
    const { alreadyActive } = await activateSubscription(payment.id, event.paystackId, event.actor);
    if (!alreadyActive) void notifyActivated(payment.id).catch(() => undefined);
    return { handled: true, reason: alreadyActive ? "already active" : "activated" };
  }
  if (event.event === "refund.processed" || event.event === "refund.failed") {
    await prisma.subscriptionPayment.update({
      where: { id: payment.id },
      data: { refundStatus: event.event === "refund.processed" ? "success" : "failed" },
    });
    if (event.event === "refund.processed") {
      void notifyOrgAdmins(payment.orgId, "billing.refund_completed", {
        amount: fmtMoney(payment.amountMinor, payment.currency),
        reference: payment.reference,
      }).catch(() => undefined);
      void notifyEmail(payment.email, "billing.refund_completed", {
        amount: fmtMoney(payment.amountMinor, payment.currency),
        reference: payment.reference,
      }, payment.orgId).catch(() => undefined);
    }
    return { handled: true, reason: "refund status recorded" };
  }
  return { handled: false, reason: `unhandled event ${event.event}` };
}

export async function refundPayment(
  paymentId: string,
  actor: Actor,
  ip?: string
): Promise<{ refundStatus: string }> {
  const payment = await prisma.subscriptionPayment.findUnique({ where: { id: paymentId } });
  if (!payment) throw new AppError("NOT_FOUND", "Payment not found");
  if (actor.orgId !== payment.orgId) throw new AppError("TENANT_ISOLATION", "Payment belongs to another organization");
  if (!isRefundEligible(payment)) {
    throw new AppError(
      "STATE_TRANSITION_INVALID",
      payment.status !== "success"
        ? "Only successful payments can be refunded"
        : payment.refundStatus
          ? "A refund has already been initiated for this payment"
          : `Refund window closed ( ${REFUND_WINDOW_DAYS} days from charge )`
    );
  }
  const { refundReference } = await requestPaystackRefund(payment.reference);
  await prisma.$transaction(async (tx) => {
    await tx.subscriptionPayment.update({
      where: { id: paymentId },
      data: { status: "refunded", refundStatus: "pending", refundReference },
    });
    await tx.organization.update({
      where: { id: payment.orgId },
      data: { subscriptionStatus: "refunded" },
    });
    await audit({
      orgId: payment.orgId,
      actor,
      action: "billing.refund_requested",
      resourceType: "subscription_payment",
      resourceId: paymentId,
      after: { reference: payment.reference, refundReference, amountMinor: payment.amountMinor, currency: payment.currency },
      ip,
    });
  });
  void notifyOrgAdmins(payment.orgId, "billing.refund_initiated", {
    amount: fmtMoney(payment.amountMinor, payment.currency),
    reference: payment.reference,
    refundReference,
  }).catch(() => undefined);
  void notifyEmail(payment.email, "billing.refund_initiated", {
    amount: fmtMoney(payment.amountMinor, payment.currency),
    reference: payment.reference,
    refundReference,
  }, payment.orgId).catch(() => undefined);
  return { refundStatus: "pending" };
}

async function maybeSendTrialEmails(orgId: string, org: OrgBillingFields & { trialReminderSentAt: Date | null; trialExpiredSentAt: Date | null }): Promise<void> {
  try {
    const state = billingState(org);
    if (org.subscriptionStatus !== "trialing" || !org.trialEndsAt) return;
    if (state.trialDaysRemaining !== null && state.trialDaysRemaining > 0 && state.trialDaysRemaining <= 3 && !org.trialReminderSentAt) {
      await notifyOrgAdmins(orgId, "billing.trial_ending", {
        daysRemaining: state.trialDaysRemaining,
        trialEndsAt: org.trialEndsAt.toISOString().slice(0, 10),
      });
      await prisma.organization.update({ where: { id: orgId }, data: { trialReminderSentAt: new Date() } });
    }
    if (state.expired && !org.trialExpiredSentAt) {
      await notifyOrgAdmins(orgId, "billing.trial_expired", {
        trialEndsAt: org.trialEndsAt.toISOString().slice(0, 10),
      });
      await prisma.organization.update({ where: { id: orgId }, data: { trialExpiredSentAt: new Date() } });
    }
  } catch (err) {
    console.warn("[billing] trial email dispatch failed:", err instanceof Error ? err.message : err);
  }
}

export async function getBillingStatus(orgId: string) {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { plan: true, subscriptionStatus: true, trialEndsAt: true, currentPeriodEnd: true, trialReminderSentAt: true, trialExpiredSentAt: true },
  });
  if (!org) throw new AppError("NOT_FOUND", "Organization not found");
  void maybeSendTrialEmails(orgId, org);
  const payments = await prisma.subscriptionPayment.findMany({
    where: { orgId },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  const state = billingState(org);
  return {
    plan: org.plan,
    subscriptionStatus: org.subscriptionStatus,
    trialEndsAt: org.trialEndsAt?.toISOString() ?? null,
    currentPeriodEnd: org.currentPeriodEnd?.toISOString() ?? null,
    trialDaysRemaining: state.trialDaysRemaining,
    daysUntilPeriodEnd: state.daysUntilPeriodEnd,
    canWrite: state.canWrite,
    expired: state.expired,
    paystackConfigured: paystackConfigured(),
    currency: env.PAYSTACK_CURRENCY,
    payments: payments.map((p) => ({
      id: p.id,
      plan: p.plan,
      cycle: p.cycle,
      amountMinor: p.amountMinor,
      currency: p.currency,
      status: p.status,
      refundStatus: p.refundStatus,
      reference: p.reference,
      createdAt: p.createdAt.toISOString(),
      refundEligible: isRefundEligible(p),
    })),
  };
}
