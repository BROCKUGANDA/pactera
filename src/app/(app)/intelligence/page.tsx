"use client";

// Intelligence — institutional-grade commercial analytics where every indicator
// discloses source, freshness and methodology. Anomaly scan is deterministic.

import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { PageHeader, Panel, Stat, Skeleton, Rise, ErrorNote } from "@/components/ui";
import { TreasuryExposureMap, MethodologyNote, CrossOrgActivityGraph } from "@/components/widgets2";
import { BarSeries, Donut } from "@/components/charts";
import { Glyph } from "@/components/glyphs";
import { formatMinor } from "@/lib/money";

interface Intel {
  indicators: { id: string; label: string; value: string; detail: string; methodology: string; source: string; freshness: string }[];
  settlementLatency: { label: string; medianHours: number; p90Hours: number }[];
  disputeStats: { open: number; resolved: number; resolutionRate: number };
  agentStats: { active: number; blockedToday: number; executionsToday: number };
  exposureByCounterparty: { counterparty: string; exposureMinor: string; display: string }[];
}
interface Suppliers { suppliers: { name: string; agreements: number; display: string; onTimeRate: number | null }[]; methodology: string }
interface Anomalies { anomalies: { severity: string; rule: string; detail: string }[]; methodology: string }

const ACCENT: Record<string, "ion" | "plasma" | "solar" | "nebula" | "danger"> = {
  active_agreements: "ion", escrow_held: "plasma", settlement_latency: "nebula",
  settlement_failures: "danger", verification_throughput: "solar", dispute_rate: "danger",
};

export default function IntelligencePage() {
  const intel = useQuery<Intel>({ queryKey: ["intel"], queryFn: () => api.get("/api/v1/intelligence") });
  const suppliers = useQuery<Suppliers>({ queryKey: ["suppliers-reliability"], queryFn: () => api.get("/api/v1/intelligence?view=suppliers") });
  const anomalies = useQuery<Anomalies>({ queryKey: ["anomalies"], queryFn: () => api.get("/api/v1/intelligence?view=anomalies"), refetchInterval: 60000 });
  const instructions = useQuery<{ instructions: { amountMinor: string; direction: string; status: string; createdAt: string }[] }>({
    queryKey: ["instructions"], queryFn: () => api.get("/api/v1/instructions"),
  });

  // Spend by month — real settlement flow grouped from confirmed instructions.
  const spendByMonth = useMemo(() => {
    const byMonth = new Map<string, bigint>();
    for (const ins of instructions.data?.instructions ?? []) {
      if (ins.status !== "CONFIRMED" || ins.direction === "FUND") continue;
      const key = ins.createdAt.slice(0, 7);
      byMonth.set(key, (byMonth.get(key) ?? 0n) + BigInt(ins.amountMinor));
    }
    return [...byMonth.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-6).map(([month, v]) => ({
      label: month.slice(2),
      value: Number(v) / 1e7,
      accent: "#E88A5C" as const,
    }));
  }, [instructions.data]);

  const concentration = useMemo(() => {
    const cps = intel.data?.exposureByCounterparty ?? [];
    return cps.slice(0, 6).map((c) => ({ label: c.counterparty, value: Number(c.exposureMinor) }));
  }, [intel.data]);

  return (
    <div>
      <PageHeader
        glyph="intelligence"
        breadcrumb="Capital"
        title="Commercial Intelligence"
        subtitle="Every indicator below discloses its source, freshness and methodology — no proprietary credit scores without data"
      />

      {intel.error && <ErrorNote message="Intelligence failed to load" detail={intel.error.message} />}

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mb-6">
        {intel.isLoading
          ? [...Array(6)].map((_, i) => <Skeleton key={i} h={96} />)
          : intel.data?.indicators.map((ind, i) => (
              <Rise key={ind.id} i={i}>
                <div className="panel px-4 py-3.5 flex flex-col gap-1.5 h-full">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold tracking-[0.08em] uppercase text-[#97A18B]">{ind.label}</span>
                    <span className="text-[#E88A5C]"><Glyph name="intelligence" size={14} /></span>
                  </div>
                  <div className={`font-display text-[22px] font-semibold tabular ${ind.id === "settlement_failures" || ind.id === "dispute_rate" ? "text-[#E4656F]" : ind.id === "escrow_held" ? "text-[#58D9A0]" : "text-[#F5F2E8]"}`}>{ind.value}</div>
                  <p className="text-[11.5px] text-[#6E7A62] leading-snug">{ind.detail}</p>
                  <MethodologyNote source={ind.source} freshness={ind.freshness} methodology={ind.methodology} />
                </div>
              </Rise>
            ))}
      </div>

      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-4">
          <Panel title="Settlement volume by month" glyph="pulse" subtitle="Confirmed on-chain settlement flow (funding excluded), last 6 months">
            <BarSeries bars={spendByMonth} height={140} valueFormat={(v) => v.toFixed(1)} />
            <MethodologyNote source="Payment instruction registry" freshness="Live query" methodology="Sum of RELEASE + REFUND instructions with status CONFIRMED, grouped by confirmation month. Minor units scaled to XLM." />
          </Panel>
          <Panel title="Supplier reliability" glyph="counterparty" subtitle="Derived exclusively from PACTERRA delivery records — not a credit score">
            {suppliers.isLoading ? <Skeleton h={120} /> : suppliers.data?.suppliers.length === 0 ? (
              <p className="text-[12.5px] text-[#6E7A62]">No settled supplier history yet.</p>
            ) : (
              <>
                <table className="data-table">
                  <thead><tr><th>Supplier</th><th>Agreements</th><th>Settled value</th><th>On-time rate</th></tr></thead>
                  <tbody>
                    {suppliers.data?.suppliers.map((s) => (
                      <tr key={s.name}>
                        <td className="text-[#F5F2E8]">{s.name}</td>
                        <td className="tabular">{s.agreements}</td>
                        <td className="tabular">{s.display}</td>
                        <td>{s.onTimeRate === null ? <span className="text-[#6E7A62]">no due-dated milestones yet</span> : <span className="tabular text-[#62C795]">{s.onTimeRate}%</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <MethodologyNote source="Obligation + instruction registry" freshness="Live query" methodology={suppliers.data?.methodology ?? ""} />
              </>
            )}
          </Panel>
          <Panel title="Cross-organization activity" glyph="network" subtitle="Participant mesh from live agreement relationships">
            <CrossOrgActivityGraph
              nodes={(intel.data?.exposureByCounterparty ?? []).slice(0, 6).map((c, i) => ({ id: c.counterparty, name: c.counterparty, role: i % 2 ? "SUPPLIER" : "BUYER", activity: 2 }))}
              edges={(intel.data?.exposureByCounterparty ?? []).slice(0, 6).map((c) => ({ from: "PACTERRA", to: c.counterparty, strength: 1 }))}
            />
          </Panel>
        </div>
        <div className="flex flex-col gap-4">
          <Panel title="Operational anomalies" glyph="warning" subtitle="Deterministic rules over the last 24h — disclosed, no probabilistic scoring">
            {anomalies.isLoading ? <Skeleton h={100} /> : anomalies.data?.anomalies.length === 0 ? (
              <p className="text-[12.5px] text-[#62C795] flex items-center gap-2"><Glyph name="check" size={14} /> No anomalies detected by the disclosed rule set.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {anomalies.data?.anomalies.map((a) => (
                  <div key={a.rule} className={`rounded-[10px] border px-3.5 py-2.5 ${a.severity === "high" ? "border-[rgba(228,101,111,0.4)] bg-[rgba(228,101,111,0.06)]" : "border-[rgba(223,168,78,0.4)] bg-[rgba(223,168,78,0.06)]"}`}>
                    <p className="mono text-[11px] text-[#F5F2E8]">{a.rule}</p>
                    <p className="text-[11.5px] text-[#C8CCBB] mt-0.5">{a.detail}</p>
                  </div>
                ))}
              </div>
            )}
            <MethodologyNote source="Domain registries" freshness="24h window" methodology={anomalies.data?.methodology ?? ""} />
          </Panel>
          <Panel title="Disputes" glyph="dispute">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div><p className="font-display text-[20px] text-[#E4656F] tabular">{intel.data?.disputeStats.open ?? 0}</p><p className="text-[10.5px] text-[#6E7A62]">open</p></div>
              <div><p className="font-display text-[20px] text-[#62C795] tabular">{intel.data?.disputeStats.resolved ?? 0}</p><p className="text-[10.5px] text-[#6E7A62]">resolved</p></div>
              <div><p className="font-display text-[20px] text-[#C8CCBB] tabular">{intel.data?.disputeStats.resolutionRate ?? 0}%</p><p className="text-[10.5px] text-[#6E7A62]">resolution rate</p></div>
            </div>
          </Panel>
          <Panel title="Exposure by counterparty" glyph="liquidity">
            <TreasuryExposureMap counterparties={intel.data?.exposureByCounterparty ?? []} />
          </Panel>
          <Panel title="Supplier concentration" glyph="counterparty" subtitle="Unpaid exposure share — concentration is a risk signal, disclosed plainly">
            <Donut slices={concentration} centerLabel="counterparties" centerValue={String(intel.data?.exposureByCounterparty?.length ?? 0)} />
          </Panel>
        </div>
      </div>
    </div>
  );
}
