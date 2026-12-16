"use client";

// Billing — commercialization surface: current plan & trial countdown,
// Paystack checkout (hosted), invoice history, and 14-day refunds.
// Activation happens server-side (verify endpoint / signed webhook);
// this page only redirects to Paystack and verifies on callback return.

import React, { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, StateChip, Skeleton, ErrorNote, Rise, MonoId } from "@/components/ui";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { useBillingStatus } from "@/components/upgrade-banner";

type Cycle = "monthly" | "yearly";

function formatMoney(amountMinor: number, currency: string): string {
  const major = amountMinor / 100;
  const prefix = currency === "USD" ? "$" : currency === "NGN" ? "₦" : `${currency} `;
  return `${prefix}${major.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function BillingPage() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useBillingStatus();
  const [cycle, setCycle] = useState<Cycle>("monthly");
  const [confirmRefundId, setConfirmRefundId] = useState<string | null>(null);
  const verifiedRef = useRef<string | null>(null);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["billing-status"] });

  const verifyMutation = useMutation({
    mutationFn: (reference: string) =>
      api.post<{ plan: string; alreadyActive: boolean }>("/api/v1/billing/verify", { reference }),
    onSuccess: (r) => {
      toast("ok", `Subscription activated — ${r.plan} plan`, r.alreadyActive ? "Already active" : "Payment confirmed by Paystack");
      invalidate();
    },
    onError: (e) => toast("err", "Payment verification failed", (e as ApiError).message),
  });

  // Paystack callback lands here as /billing?reference=… — verify server-side once.
  useEffect(() => {
    const ref = new URLSearchParams(window.location.search).get("reference");
    if (ref && verifiedRef.current !== ref) {
      verifiedRef.current = ref;
      verifyMutation.mutate(ref);
      window.history.replaceState(null, "", window.location.pathname);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const checkoutMutation = useMutation({
    mutationFn: (v: { plan: "starter" | "pro"; cycle: Cycle }) =>
      api.post<{ authorizationUrl: string; reference: string }>("/api/v1/billing/checkout", v),
    onSuccess: (r) => {
      window.location.href = r.authorizationUrl;
    },
    onError: (e) => toast("err", "Checkout failed", (e as ApiError).message),
  });

  const refundMutation = useMutation({
    mutationFn: (paymentId: string) =>
      api.post<{ refundStatus: string }>("/api/v1/billing/refund", { paymentId }),
    onSuccess: () => {
      toast("ok", "Refund initiated", "Paystack is processing the refund to the original payment method");
      setConfirmRefundId(null);
      invalidate();
    },
    onError: (e) => toast("err", "Refund failed", (e as ApiError).message),
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <PageHeader title="Billing" subtitle="Plans, invoices and refunds" glyph="treasury" />
        <Skeleton h={220} />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="space-y-4">
        <PageHeader title="Billing" subtitle="Plans, invoices and refunds" glyph="treasury" />
        <ErrorNote message="Failed to load billing status. Please retry." />
      </div>
    );
  }

  const statusChipState =
    data.subscriptionStatus === "active" ? "ACTIVE" :
    data.subscriptionStatus === "trialing" ? (data.canWrite ? "IN_PROGRESS" : "EXPIRED") :
    data.subscriptionStatus === "refunded" ? "CANCELLED" :
    data.subscriptionStatus === "past_due" ? "ON_HOLD" : "CANCELLED";
  const statusLabel =
    data.subscriptionStatus === "active" ? "Active" :
    data.subscriptionStatus === "trialing" ? (data.canWrite ? "Free trial" : "Trial ended") :
    data.subscriptionStatus === "refunded" ? "Refunded" :
    data.subscriptionStatus === "past_due" ? "Past due" : "Cancelled";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Billing"
        subtitle="7-day free trial, then Paystack subscriptions. Cancel anytime — refund within 14 days of any charge."
        glyph="treasury"
      />

      {!data.paystackConfigured && (
        <ErrorNote message="Payments are not configured in this deployment yet (PAYSTACK_SECRET_KEY unset). Checkout buttons are disabled; trial access is unaffected." />
      )}

      <Rise>
        <Panel title="Current plan">
          <div className="flex flex-wrap items-center gap-4 py-1">
            <StateChip state={statusChipState} />
            <span className="text-[13px] text-[#C9D2BD]">{statusLabel}</span>
            <span className="text-[15px] font-semibold capitalize">{data.plan} plan</span>
            {data.subscriptionStatus === "trialing" && data.trialEndsAt && (
              <span className="text-[13px] text-[#97A18B]">
                {data.canWrite
                  ? `${data.trialDaysRemaining} day${data.trialDaysRemaining === 1 ? "" : "s"} of free trial remaining (ends ${new Date(data.trialEndsAt).toLocaleDateString()})`
                  : `Trial ended ${new Date(data.trialEndsAt).toLocaleDateString()} — upgrade to regain write access`}
              </span>
            )}
            {data.subscriptionStatus === "active" && data.currentPeriodEnd && (
              <span className="text-[13px] text-[#97A18B]">
                Current period ends {new Date(data.currentPeriodEnd).toLocaleDateString()}
              </span>
            )}
            {data.subscriptionStatus === "active" && !data.currentPeriodEnd && (
              <span className="text-[13px] text-[#97A18B]">Comped workspace — no billing period</span>
            )}
          </div>
        </Panel>
      </Rise>

      <Rise>
        <Panel title="Plans">
          <div className="flex items-center gap-2 mb-4" role="group" aria-label="Billing cycle">
            {(["monthly", "yearly"] as Cycle[]).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCycle(c)}
                className={`rounded-full px-4 py-1.5 text-[12.5px] font-medium capitalize transition-colors ${
                  cycle === c ? "bg-[#27D7B0] text-[#04110C]" : "border border-[rgba(151,161,139,0.25)] text-[#C9D2BD] hover:border-[rgba(69,228,255,0.5)]"
                }`}
              >
                {c}{c === "yearly" ? " · 2 months free" : ""}
              </button>
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {data.plans.map((p) => {
              const minor = cycle === "monthly" ? p.monthlyMinor : p.yearlyMinor;
              const isCurrent = data.plan === p.id && data.subscriptionStatus === "active";
              return (
                <div key={p.id} className="rounded-[12px] border border-[rgba(151,161,139,0.16)] bg-[rgba(10,16,12,0.55)] p-5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[17px] font-bold">{p.name}</h3>
                    {isCurrent && <span className="rounded-full border border-[rgba(39,215,176,0.45)] bg-[rgba(39,215,176,0.1)] px-3 py-1 text-[11px] font-semibold text-[#27D7B0]">Current plan</span>}
                  </div>
                  <p className="text-[13px] text-[#97A18B] mt-1">{p.tagline}</p>
                  <p className="mt-4 text-[26px] font-bold tabular-nums">
                    {formatMoney(minor, data.currency)}
                    <span className="text-[13px] font-medium text-[#97A18B]"> /{cycle === "monthly" ? "month" : "year"}</span>
                  </p>
                  <ul className="mt-4 space-y-1.5 text-[13px] text-[#C9D2BD]">
                    {p.features.map((f) => (
                      <li key={f} className="flex gap-2"><Glyph name="verification" size={14} /><span>{f}</span></li>
                    ))}
                  </ul>
                  <Button
                    className="mt-5 w-full"
                    variant={p.id === "pro" ? "gold" : "primary"}
                    glyph="settlement"
                    loading={checkoutMutation.isPending}
                    disabled={!data.paystackConfigured || isCurrent}
                    onClick={() => checkoutMutation.mutate({ plan: p.id as "starter" | "pro", cycle })}
                  >
                    {isCurrent ? "Current plan" : `Upgrade to ${p.name} via Paystack`}
                  </Button>
                </div>
              );
            })}
          </div>
          <p className="mt-4 text-[12px] text-[#6E7A62]">
            Secure checkout by Paystack (card, transfer, USSD). Your trial keeps working until it expires — upgrading
            mid-trial starts your paid period today.
          </p>
        </Panel>
      </Rise>

      <Rise>
        <Panel title="Invoices & payments">
          {data.payments.length === 0 ? (
            <p className="text-[13px] text-[#97A18B] py-2">No payments yet. Trial workspaces and comped demo organizations have no invoices.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="text-[#6E7A62] border-b border-[rgba(151,161,139,0.14)]">
                    <th className="py-2 pr-4 font-medium">Date</th>
                    <th className="py-2 pr-4 font-medium">Plan</th>
                    <th className="py-2 pr-4 font-medium">Amount</th>
                    <th className="py-2 pr-4 font-medium">Reference</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                    <th className="py-2 font-medium text-right">Refund</th>
                  </tr>
                </thead>
                <tbody>
                  {data.payments.map((p) => (
                    <tr key={p.id} className="border-b border-[rgba(151,161,139,0.08)]">
                      <td className="py-2.5 pr-4 whitespace-nowrap">{new Date(p.createdAt).toLocaleDateString()}</td>
                      <td className="py-2.5 pr-4 capitalize">{p.plan} · {p.cycle}</td>
                      <td className="py-2.5 pr-4 tabular-nums">{formatMoney(p.amountMinor, p.currency)}</td>
                      <td className="py-2.5 pr-4"><MonoId value={p.reference} /></td>
                      <td className="py-2.5 pr-4">
                        <StateChip state={p.status === "success" ? "CONFIRMED" : p.status === "refunded" ? "CANCELLED" : p.status === "failed" ? "FAILED" : "PENDING"} />
                        {p.refundStatus && <span className="ml-2 text-[11.5px] text-[#97A18B]">refund {p.refundStatus}</span>}
                      </td>
                      <td className="py-2.5 text-right">
                        {p.refundEligible && (
                          confirmRefundId === p.id ? (
                            <span className="inline-flex gap-2">
                              <Button size="sm" variant="danger" loading={refundMutation.isPending} onClick={() => refundMutation.mutate(p.id)}>
                                Confirm refund
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setConfirmRefundId(null)}>Keep</Button>
                            </span>
                          ) : (
                            <Button size="sm" variant="ghost" glyph="audit" onClick={() => setConfirmRefundId(p.id)}>
                              Refund
                            </Button>
                          )
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-[12px] text-[#6E7A62]">
            Refunds are available within 14 days of a successful charge and return to the original payment method via Paystack.
          </p>
        </Panel>
      </Rise>
    </div>
  );
}
