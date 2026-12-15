"use client";

// Command Centre — global operational overview. Orbit Engine renders LIVE
// application state; every widget below it is real data from the API.

import React, { useState } from "react";
import dynamic from "next/dynamic";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { PageHeader, Panel, Stat, StateChip, Button, Rise, Skeleton, EmptyState, MonoId, Progress } from "@/components/ui";
import { ActivityTimeline, TreasuryExposureMap, IntegrationHealthMonitor } from "@/components/widgets2";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { feedbackTone } from "@/lib/stores";

const OrbitEngine = dynamic(() => import("@/components/orbit/OrbitEngine"), { ssr: false, loading: () => <div className="skeleton w-full h-[300px]" /> });

interface Overview {
  indicators: { id: string; label: string; value: string; detail: string; methodology: string; source: string; freshness: string }[];
  disputeStats: { open: number; resolved: number; resolutionRate: number };
  agentStats: { active: number; blockedToday: number; executionsToday: number };
  exposureByCounterparty: { counterparty: string; exposureMinor: string; display: string }[];
}
interface TimelineResp { events: { id: string; topic: string; createdAt: string; payload: Record<string, unknown>; aggregateType?: string }[] }
interface Health {
  status: string; network: string; executorLabel: string; settlementFeeBps: number;
  integrations: { horizon: { status: string; latencyMs: number; detail: string }; soroban: { status: string; latencyMs: number; detail: string }; friendbot: { status: string } };
  ledger: { sequence: number; time: string } | null;
}
interface AgreementsResp {
  agreements: {
    id: string; reference: string; title: string; status: string; totalMinor: string; currency: string;
    supplierOrg: { name: string }; buyerOrg: { name: string };
    obligations: { status: string; title: string; key: string }[];
  }[];
}
interface TreasuryResp { exposureMinor: string; exposureDisplay: string; disclosure: string; balances: { address: string; label: string; kind: string; onChainMinor: string; onChainDisplay: string; exists: boolean }[] }

export default function CommandPage() {
  const qc = useQueryClient();
  const overview = useQuery<Overview>({ queryKey: ["intel"], queryFn: () => api.get("/api/v1/intelligence") });
  const timeline = useQuery<TimelineResp>({ queryKey: ["timeline"], queryFn: () => api.get("/api/v1/intelligence?view=timeline") });
  const health = useQuery<Health>({ queryKey: ["health"], queryFn: () => api.get("/api/v1/public/health"), refetchInterval: 30000 });
  const agreements = useQuery<AgreementsResp>({ queryKey: ["agreements"], queryFn: () => api.get("/api/v1/agreements") });
  const treasury = useQuery<TreasuryResp>({ queryKey: ["treasury"], queryFn: () => api.get("/api/v1/treasury") });

  const provision = useMutation({
    mutationFn: () => api.post("/api/v1/treasury", { action: "provision", label: "Operations treasury" }),
    onSuccess: () => {
      feedbackTone("confirm");
      toast("ok", "Treasury provisioned", "A Stellar testnet account was created and funded via friendbot. The attestation signing key was provisioned too.");
      qc.invalidateQueries();
    },
    onError: (e) => toast("err", "Provisioning failed", (e as Error).message),
  });

  const agreementsList = agreements.data?.agreements ?? [];
  const orbitData = {
    participants: [
      ...(agreementsList.length ? [{ id: "buyer", label: agreementsList[0].buyerOrg?.name ?? "Buyer", kind: "BUYER" }] : []),
      ...agreementsList.slice(0, 4).map((a, i) => ({ id: `s${i}`, label: a.supplierOrg?.name ?? "Supplier", kind: "SUPPLIER" })),
    ],
    fundedCount: agreementsList.filter((a) => ["FUNDED", "SETTLING"].includes(a.status)).length,
    verifiedCount: agreementsList.flatMap((a) => a.obligations).filter((o) => o.status === "VERIFIED").length,
    releasedCount: agreementsList.flatMap((a) => a.obligations).filter((o) => o.status === "RELEASED").length,
    disputedCount: agreementsList.flatMap((a) => a.obligations).filter((o) => o.status === "DISPUTED").length,
  };

  const pendingApprovalsHint = overview.data?.indicators.find((i) => i.id === "escrow_held");

  return (
    <div>
      <PageHeader
        glyph="compass"
        title="Command Centre"
        subtitle="Your commercial infrastructure at a glance — every figure below is live from your workspace"
        actions={
          <>
            <Button variant="ghost" size="sm" glyph="orbit" onClick={() => health.refetch()}>
              Refresh systems
            </Button>
            {!treasury.data?.balances.some((b) => b.kind === "OPERATIONS") && (
              <Button size="sm" glyph="treasury" loading={provision.isPending} onClick={() => provision.mutate()}>
                Provision treasury
              </Button>
            )}
          </>
        }
      />

      {/* System status strip */}
      <Rise className="panel panel-glow px-5 py-3.5 mb-6 flex flex-wrap items-center gap-x-8 gap-y-2">
        <span className="flex items-center gap-2 text-[12.5px]">
          <span className={`w-2 h-2 rounded-full ${health.data?.status === "operational" ? "bg-[#35C995] shadow-[0_0_8px_#35C995]" : "bg-[#F3B84F] shadow-[0_0_8px_#F3B84F]"}`} />
          Stellar {health.data?.network ?? "…"}
          {health.data?.ledger && <span className="mono text-[11px] text-[#55648A]">ledger #{health.data.ledger.sequence}</span>}
        </span>
        <span className="text-[11.5px] text-[#7C8DB0]">Executor: <span className="text-[#B8C4DE]">{health.data?.executorLabel ?? "—"}</span></span>
        <span className="text-[11.5px] text-[#7C8DB0]">Settlement fee: <span className="text-[#B8C4DE]">{((health.data?.settlementFeeBps ?? 0) / 100).toFixed(2)}%</span> (disclosed before every irreversible action)</span>
        <span className="flex-1" />
        <span className="flex items-center gap-4 text-[11px] text-[#55648A]">
          <span>Horizon {health.data?.integrations.horizon.status} · {health.data?.integrations.horizon.latencyMs ?? "–"}ms</span>
          <span>Soroban RPC {health.data?.integrations.soroban.status} · {health.data?.integrations.soroban.latencyMs ?? "–"}ms</span>
        </span>
      </Rise>

      {/* Orbit engine */}
      <div className="relative mb-6">
        <OrbitEngine data={orbitData} height={300} />
      </div>

      {/* Indicator grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        {overview.isLoading
          ? [...Array(4)].map((_, i) => <Skeleton key={i} h={92} />)
          : overview.data?.indicators.slice(0, 4).map((ind, i) => (
              <Rise key={ind.id} i={i}>
                <Stat label={ind.label} value={ind.value} glyph={ind.id === "escrow_held" ? "escrow" : ind.id === "settlement_latency" ? "pulse" : ind.id === "active_agreements" ? "agreement" : "warning"} detail={ind.detail} accent={ind.id === "settlement_failures" ? "danger" : ind.id === "escrow_held" ? "plasma" : "ion"} />
              </Rise>
            ))}
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        {/* Activity timeline */}
        <div className="lg:col-span-2">
          <Panel title="Financial activity" glyph="pulse" subtitle="Domain events across your agreements — the proof-carrying transaction trail">
            {timeline.isLoading ? <Skeleton h={200} /> : timeline.data?.events.length ? (
              <ActivityTimeline events={timeline.data.events} max={12} />
            ) : (
              <EmptyState glyph="pulse" title="No activity yet" detail="Create a procurement request or agreement to start the trail." />
            )}
          </Panel>
        </div>

        {/* Exposure + approvals */}
        <div className="flex flex-col gap-4">
          <Panel title="Buyer exposure" glyph="liquidity">
            <TreasuryExposureMap counterparties={overview.data?.exposureByCounterparty ?? []} exposureDisplay={treasury.data?.exposureDisplay} />
          </Panel>
          <Panel title="AgentOS activity" glyph="agent">
            <div className="flex flex-col gap-2 text-[12.5px]">
              <div className="flex justify-between"><span className="text-[#7C8DB0]">Active agents</span><span className="tabular text-[#F2F6FF]">{overview.data?.agentStats.active ?? 0}</span></div>
              <div className="flex justify-between"><span className="text-[#7C8DB0]">Executions (24h)</span><span className="tabular text-[#F2F6FF]">{overview.data?.agentStats.executionsToday ?? 0}</span></div>
              <div className="flex justify-between"><span className="text-[#7C8DB0]">Policy blocks (24h)</span><span className={`tabular ${(overview.data?.agentStats.blockedToday ?? 0) > 0 ? "text-[#FF647C]" : "text-[#F2F6FF]"}`}>{overview.data?.agentStats.blockedToday ?? 0}</span></div>
            </div>
          </Panel>
          {pendingApprovalsHint && (
            <Panel title="Escrow held" glyph="escrow">
              <p className="font-display text-[22px] tabular text-[#27D7B0]">{pendingApprovalsHint.value}</p>
              <p className="text-[11.5px] text-[#55648A] mt-1">{pendingApprovalsHint.detail}</p>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
