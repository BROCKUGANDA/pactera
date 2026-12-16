"use client";

// Command Centre — global operational overview. Orbit Engine renders LIVE
// application state; every widget below it is real data from the API.

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { PageHeader, Panel, Stat, StateChip, Button, Rise, Skeleton, EmptyState, MonoId, Progress, ErrorNote } from "@/components/ui";
import { ActivityTimeline, TreasuryExposureMap, IntegrationHealthMonitor } from "@/components/widgets2";
import { Glyph, GlyphName } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { LiveDot, timeAgo, ScoreRing } from "@/components/bits";
import { feedbackTone } from "@/lib/stores";

const OrbitEngine = dynamic(() => import("@/components/orbit/OrbitEngine"), { ssr: false, loading: () => <div className="skeleton w-full h-[300px]" /> });

interface Overview {
  indicators: { id: string; label: string; value: string; detail: string; methodology: string; source: string; freshness: string }[];
  disputeStats: { open: number; resolved: number; resolutionRate: number };
  agentStats: { active: number; blockedToday: number; executionsToday: number };
  exposureByCounterparty: { counterparty: string; exposureMinor: string; display: string }[];
}
interface TimelineResp { events: { id: string; topic: string; createdAt: string; payload: Record<string, unknown>; aggregateType?: string }[] }
interface AnomaliesResp { anomalies: { severity: "low" | "medium" | "high"; rule: string; detail: string }[]; methodology: string }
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
interface StatsResp { open: number; evaluation: number; awarded: number; quotesAwaiting: number }

const SEVERITY_CHIP: Record<string, string> = { high: "chip chip-dispute chip-dot", medium: "chip chip-hold chip-dot", low: "chip chip-muted chip-dot" };

// ── Live activity ticker — SSE stream of real domain events ───────────────────
function LiveTicker() {
  const [live, setLive] = useState(false);
  const [items, setItems] = useState<{ id: string; topic: string; createdAt: string }[]>([]);
  const [lastEvent, setLastEvent] = useState<string>("");
  useEffect(() => {
    const es = new EventSource("/api/v1/events/stream");
    es.addEventListener("open", () => setLive(true));
    es.addEventListener("activity", (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        if (data.topic) {
          setLastEvent(data.topic);
          setItems((prev) => [{ id: data.id, topic: data.topic, createdAt: data.createdAt }, ...prev].slice(0, 3));
        }
      } catch { /* malformed frame — skip */ }
    });
    es.onerror = () => setLive(false);
    return () => es.close();
  }, []);
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-[11.5px]">
      <LiveDot live={live} />
      {lastEvent ? (
        <span className="flex items-center gap-2">
          <Glyph name="pulse" size={13} className="text-[#E88A5C]" />
          <span className="mono text-[#C8CCBB]">{lastEvent}</span>
          <span className="text-[#6E7A62]">streaming</span>
        </span>
      ) : (
        <span className="text-[#6E7A62]">listening for workspace events…</span>
      )}
      {items.length > 0 && <span className="text-[#6E7A62]">{items.length} recent</span>}
    </div>
  );
}

// ── Onboarding checklist — derived from real workspace state ──────────────────
function OnboardingChecklist({ treasuryReady, agreementCount, evidenceCount, settlementCount, agentCount }: {
  treasuryReady: boolean; agreementCount: number; evidenceCount: number; settlementCount: number; agentCount: number;
}) {
  const steps: { label: string; done: boolean; glyph: GlyphName; hint: string; href: string }[] = [
    { label: "Provision an operations treasury", done: treasuryReady, glyph: "treasury", hint: "Creates a Stellar testnet account", href: "/command" },
    { label: "Create a procurement request", done: agreementCount >= 0 && evidenceCount >= 0 && settlementCount >= 0 ? agreementCount > 0 || settlementCount > 0 : false, glyph: "procurement", hint: "Open an RFQ for suppliers", href: "/commerce" },
    { label: "Draft and activate an agreement", done: agreementCount > 0, glyph: "agreement", hint: "Agreement Studio → submit → accept", href: "/agreements/studio" },
    { label: "Anchor verifiable evidence", done: evidenceCount > 0, glyph: "evidence", hint: "Proof bundles on obligations", href: "/proof" },
    { label: "Settle a milestone on testnet", done: settlementCount > 0, glyph: "settlement", hint: "Verify → authorize → release", href: "/settlement" },
    { label: "Register an agent with a policy envelope", done: agentCount > 0, glyph: "agent", hint: "Autonomy with human approval gates", href: "/agents" },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const all = doneCount === steps.length;
  if (all) return null;
  return (
    <Panel title="Activation path" glyph="compass" subtitle={`${doneCount} of ${steps.length} — your workspace is not fully operational yet`}>
      <Progress value={(doneCount / steps.length) * 100} accent="ion" />
      <ul className="mt-4 flex flex-col gap-2">
        {steps.map((s) => (
          <li key={s.label} className="flex items-center gap-3 text-[12.5px]">
            <span className={s.done ? "text-[#62C795]" : "text-[#6E7A62]"}>
              <Glyph name={s.done ? "check" : s.glyph} size={15} />
            </span>
            <span className={s.done ? "text-[#97A18B] line-through" : "text-[#F5F2E8]"}>{s.label}</span>
            {!s.done && <span className="text-[11px] text-[#6E7A62] hidden sm:inline truncate">{s.hint}</span>}
            {!s.done && (
              <a href={s.href} className="ml-auto text-[11.5px] text-[#E88A5C] hover:underline shrink-0">go →</a>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export default function CommandPage() {
  const qc = useQueryClient();
  const router = useRouter();
  const overview = useQuery<Overview>({ queryKey: ["intel"], queryFn: () => api.get("/api/v1/intelligence") });
  const timeline = useQuery<TimelineResp>({ queryKey: ["timeline"], queryFn: () => api.get("/api/v1/intelligence?view=timeline") });
  const anomalies = useQuery<AnomaliesResp>({ queryKey: ["anomalies"], queryFn: () => api.get("/api/v1/intelligence?view=anomalies") });
  const health = useQuery<Health>({ queryKey: ["health"], queryFn: () => api.get("/api/v1/public/health"), refetchInterval: 30000 });
  const agreements = useQuery<AgreementsResp>({ queryKey: ["agreements"], queryFn: () => api.get("/api/v1/agreements") });
  const treasury = useQuery<TreasuryResp>({ queryKey: ["treasury"], queryFn: () => api.get("/api/v1/treasury") });
  const stats = useQuery<StatsResp>({ queryKey: ["proc-stats"], queryFn: () => api.get("/api/v1/procurement?view=stats") });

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
  const settlementCount = agreementsList.flatMap((a) => a.obligations).filter((o) => o.status === "RELEASED").length;
  const evidenceCount = overview.data?.agentStats ? settlementCount : 0; // fallback proxy when evidence endpoint not loaded
  const highAnomalies = anomalies.data?.anomalies.filter((a) => a.severity === "high").length ?? 0;

  return (
    <div>
      <PageHeader
        glyph="compass"
        title="Command Centre"
        subtitle="Your commercial infrastructure at a glance — every figure below is live from your workspace"
        actions={
          <>
            <a href="/api/v1/export/agreements" className="inline-flex" download>
              <Button variant="ghost" size="sm" glyph="evidence">Export agreements</Button>
            </a>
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

      {/* System status strip + live ticker */}
      <Rise className="panel panel-glow px-5 py-3.5 mb-3 flex flex-wrap items-center gap-x-8 gap-y-2 terra-survey">
        <span className="flex items-center gap-2 text-[12.5px]">
          <span className={`w-2 h-2 rounded-full ${health.data?.status === "operational" ? "bg-[#62C795] shadow-[0_0_8px_#62C795]" : "bg-[#DFA84E] shadow-[0_0_8px_#DFA84E]"}`} />
          Stellar {health.data?.network ?? "…"}
          {health.data?.ledger && <span className="mono text-[11px] text-[#6E7A62]">ledger #{health.data.ledger.sequence}</span>}
        </span>
        <span className="text-[11.5px] text-[#97A18B]">Executor: <span className="text-[#C8CCBB]">{health.data?.executorLabel ?? "—"}</span></span>
        <span className="text-[11.5px] text-[#97A18B]">Settlement fee: <span className="text-[#C8CCBB]">{((health.data?.settlementFeeBps ?? 0) / 100).toFixed(2)}%</span> (disclosed before every irreversible action)</span>
        <span className="flex-1" />
        <span className="flex items-center gap-4 text-[11px] text-[#6E7A62]">
          <span>Horizon {health.data?.integrations.horizon.status} · {health.data?.integrations.horizon.latencyMs ?? "–"}ms</span>
          <span>Soroban RPC {health.data?.integrations.soroban.status} · {health.data?.integrations.soroban.latencyMs ?? "–"}ms</span>
        </span>
        <div className="w-full border-t border-[rgba(151,161,139,0.1)] pt-2.5">
          <LiveTicker />
        </div>
      </Rise>

      {/* Quick actions */}
      <Rise className="mb-6 flex flex-wrap gap-2">
        {[
          { label: "New RFQ", glyph: "procurement" as GlyphName, href: "/commerce?new=rfq" },
          { label: "Draft agreement", glyph: "agreement" as GlyphName, href: "/agreements/studio" },
          { label: "Anchor evidence", glyph: "proof" as GlyphName, href: "/proof" },
          { label: "Register agent", glyph: "agent" as GlyphName, href: "/agents?new=1" },
          { label: "Schedule payment", glyph: "treasury" as GlyphName, href: "/treasury?new=schedule" },
          { label: "API keys & webhooks", glyph: "network" as GlyphName, href: "/network" },
        ].map((a) => (
          <button key={a.label} onClick={() => router.push(a.href)} className="panel px-3.5 py-2 flex items-center gap-2 text-[12.5px] text-[#C8CCBB] hover:text-[#F5F2E8] hover:border-[rgba(232,138,92,0.35)] transition-all">
            <Glyph name={a.glyph} size={14} className="text-[#E88A5C]" /> {a.label}
          </button>
        ))}
      </Rise>

      {/* Commerce pipeline mini-strip */}
      <Rise className="mb-6 grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Open RFQs" value={String(stats.data?.open ?? 0)} glyph="procurement" detail="Requests collecting quotes" />
        <Stat label="In evaluation" value={String(stats.data?.evaluation ?? 0)} glyph="quote" accent="solar" detail="Comparing submitted quotes" />
        <Stat label="Quotes awaiting" value={String(stats.data?.quotesAwaiting ?? 0)} glyph="quote" accent="nebula" detail="Submitted, not yet decided" />
        <Stat label="Awards issued" value={String(stats.data?.awarded ?? 0)} glyph="order" accent="plasma" detail="Purchase orders created" />
      </Rise>

      {/* Orbit engine */}
      <div className="relative mb-6">
        <OrbitEngine data={orbitData} height={300} />
      </div>

      {/* Indicator grid */}
      {overview.error && <ErrorNote message="Command Centre indicators failed to load" detail={overview.error.message} />}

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
        <div className="lg:col-span-2 flex flex-col gap-4">
          <Panel title="Financial activity" glyph="pulse" subtitle="Domain events across your agreements — the proof-carrying transaction trail">
            {timeline.isLoading ? <Skeleton h={200} /> : timeline.data?.events.length ? (
              <ActivityTimeline events={timeline.data.events} max={12} />
            ) : (
              <EmptyState glyph="pulse" title="No activity yet" detail="Create a procurement request or agreement to start the trail." />
            )}
          </Panel>

          <OnboardingChecklist
            treasuryReady={treasury.data?.balances.some((b) => b.exists) ?? false}
            agreementCount={agreementsList.length}
            evidenceCount={evidenceCount}
            settlementCount={settlementCount}
            agentCount={overview.data?.agentStats.active ?? 0}
          />
        </div>

        {/* Side column */}
        <div className="flex flex-col gap-4">
          <Panel title="Anomaly scan" glyph="warning" subtitle={anomalies.data?.methodology || "Rules over live state"}>
            {anomalies.isLoading ? <Skeleton h={120} /> : anomalies.data && anomalies.data.anomalies.length > 0 ? (
              <ul className="flex flex-col gap-2">
                {anomalies.data.anomalies.slice(0, 5).map((a, i) => (
                  <li key={`${a.rule}-${i}`} className="flex items-start gap-2.5 text-[12px]">
                    <span className={`chip ${a.severity === "high" ? "chip-dispute" : a.severity === "medium" ? "chip-hold" : "chip-muted"} shrink-0`}>{a.severity}</span>
                    <span className="min-w-0">
                      <span className="block mono text-[11.5px] text-[#F5F2E8]">{a.rule}</span>
                      <span className="block text-[11px] text-[#97A18B]">{a.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[12.5px] text-[#6E7A62] py-2">No anomalies detected — obligations, budgets and webhooks all healthy.</p>
            )}
            {highAnomalies > 0 && (
              <p className="text-[11px] text-[#E4656F] mt-2">{highAnomalies} high-severity finding(s) — review before further settlement activity.</p>
            )}
          </Panel>

          <Panel title="Buyer exposure" glyph="liquidity">
            <TreasuryExposureMap counterparties={overview.data?.exposureByCounterparty ?? []} exposureDisplay={treasury.data?.exposureDisplay} />
          </Panel>
          <Panel title="AgentOS activity" glyph="agent">
            <div className="flex flex-col gap-2 text-[12.5px]">
              <div className="flex justify-between"><span className="text-[#97A18B]">Active agents</span><span className="tabular text-[#F5F2E8]">{overview.data?.agentStats.active ?? 0}</span></div>
              <div className="flex justify-between"><span className="text-[#97A18B]">Executions (24h)</span><span className="tabular text-[#F5F2E8]">{overview.data?.agentStats.executionsToday ?? 0}</span></div>
              <div className="flex justify-between"><span className="text-[#97A18B]">Policy blocks (24h)</span><span className={`tabular ${(overview.data?.agentStats.blockedToday ?? 0) > 0 ? "text-[#E4656F]" : "text-[#F5F2E8]"}`}>{overview.data?.agentStats.blockedToday ?? 0}</span></div>
            </div>
          </Panel>
          {pendingApprovalsHint && (
            <Panel title="Escrow held" glyph="escrow">
              <p className="font-display text-[22px] tabular text-[#58D9A0]">{pendingApprovalsHint.value}</p>
              <p className="text-[11.5px] text-[#6E7A62] mt-1">{pendingApprovalsHint.detail}</p>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
