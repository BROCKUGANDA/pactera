"use client";

// Trial/commercialization banner — shown in the app shell when the
// organization's free trial is ending or has ended, or a paid period is
// about to lapse. Reads GET /api/v1/billing/status; hidden while loading,
// on error (fail-open), and for comped/legacy orgs with no trial deadline.

import React, { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { Glyph } from "@/components/glyphs";

export interface BillingStatus {
  plan: string;
  subscriptionStatus: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  trialDaysRemaining: number | null;
  daysUntilPeriodEnd: number | null;
  canWrite: boolean;
  expired: boolean;
  paystackConfigured: boolean;
  currency: string;
  plans: { id: string; name: string; tagline: string; monthlyMinor: number; yearlyMinor: number; features: string[] }[];
  payments: {
    id: string; plan: string; cycle: string; amountMinor: number; currency: string;
    status: string; refundStatus: string | null; reference: string; createdAt: string; refundEligible: boolean;
  }[];
}

export function useBillingStatus() {
  return useQuery<BillingStatus>({
    queryKey: ["billing-status"],
    queryFn: () => api.get<BillingStatus>("/api/v1/billing/status"),
    staleTime: 60_000,
    retry: false,
  });
}

export function UpgradeBanner() {
  const pathname = usePathname();
  const [dismissed, setDismissed] = useState(false);
  const { data } = useBillingStatus();

  if (!data || pathname?.startsWith("/billing")) return null;

  const trialEnding =
    data.subscriptionStatus === "trialing" &&
    data.trialDaysRemaining !== null &&
    data.canWrite &&
    data.trialDaysRemaining <= 3;
  const periodEnding =
    data.subscriptionStatus === "active" &&
    data.daysUntilPeriodEnd !== null &&
    data.daysUntilPeriodEnd <= 7 &&
    data.daysUntilPeriodEnd > 0;
  const expired = data.expired && !data.canWrite;

  if (!expired && !trialEnding && !periodEnding) return null;
  if (dismissed && !expired) return null;

  const styles = expired
    ? "border-[rgba(228,101,111,0.4)] bg-[rgba(228,101,111,0.1)] text-[#F3B7BE]"
    : "border-[rgba(232,163,61,0.4)] bg-[rgba(232,163,61,0.09)] text-[#F2BC68]";
  const message = expired
    ? "Your 7-day free trial has ended. Upgrade to keep creating agreements, funding escrows, and settling milestones — your history stays readable."
    : trialEnding
      ? `You have ${data.trialDaysRemaining} day${data.trialDaysRemaining === 1 ? "" : "s"} left in your free trial. Upgrade now to avoid interruption.`
      : `Your ${data.plan} plan renews in ${data.daysUntilPeriodEnd} day${data.daysUntilPeriodEnd === 1 ? "" : "s"}.`;

  return (
    <div role="alert" className={`mx-5 lg:mx-8 mt-4 flex flex-wrap items-center gap-3 rounded-[10px] border px-4 py-2.5 text-[12.5px] ${styles}`}>
      <Glyph name="treasury" size={16} />
      <span className="flex-1 min-w-[220px]">{message}</span>
      <Link
        href="/billing"
        className="rounded-[8px] bg-[#27D7B0] px-3.5 py-1.5 font-semibold text-[#04110C] hover:bg-[#35E8C3] transition-colors"
      >
        Upgrade plan
      </Link>
      {!expired && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => setDismissed(true)}
          className="opacity-70 hover:opacity-100 transition-opacity px-1"
        >
          ✕
        </button>
      )}
    </div>
  );
}
