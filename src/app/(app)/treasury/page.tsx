"use client";

// Treasury — on-chain observed balances vs internal projections (never
// conflated), exposure map, deterministic cash-flow forecast, scheduled payments.

import React, { useState, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, Stat, Skeleton, EmptyState, Field, Input, Dialog, Rise, MonoId, StateChip, ErrorNote } from "@/components/ui";
import { TreasuryExposureMap, MethodologyNote } from "@/components/widgets2";
import { Countdown } from "@/components/bits";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { feedbackTone } from "@/lib/stores";
import { formatMinor, fromMinor, toMinor } from "@/lib/money";

interface Treasury {
  balances: { address: string; label: string; kind: string; onChainMinor: string; onChainDisplay: string; exists: boolean }[];
  projectionMinor: string;
  projectionDisplay: string;
  exposureMinor: string;
  exposureDisplay: string;
  disclosure: string;
  escrows: { id: string; address: string; status: string; fundedMinor: string; releasedMinor: string; refundedMinor: string; agreement: { reference: string; status: string } }[];
}
interface Forecast { points: { day: string; inflowMinor: string; outflowMinor: string; netMinor: string }[]; methodology: string; oracle?: { symbol: string; price: string; source: string; fetchedAt: string } | null }
interface Intel { exposureByCounterparty: { counterparty: string; exposureMinor: string; display: string }[] }
interface Scheduled { scheduled: { id: string; label: string; amountMinor: string; assetCode: string; dueAt: string; status: string }[] }
interface Recon { entries: { id: string; txHash: string; direction: string; amountMinor: string; status: string; observedAt: string }[]; matched: number; unmatched: number; missing: number; healthy: boolean }

export default function TreasuryPage() {
  const qc = useQueryClient();
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const treasury = useQuery<Treasury>({ queryKey: ["treasury"], queryFn: () => api.get("/api/v1/treasury") });
  const forecast = useQuery<Forecast>({ queryKey: ["forecast"], queryFn: () => api.get("/api/v1/treasury?view=forecast&days=30") });
  const intel = useQuery<Intel>({ queryKey: ["intel"], queryFn: () => api.get("/api/v1/intelligence") });
  const scheduled = useQuery<Scheduled>({ queryKey: ["scheduled"], queryFn: () => api.get("/api/v1/treasury?view=scheduled") });
  const recon = useQuery<Recon>({ queryKey: ["recon"], queryFn: () => api.get("/api/v1/treasury?view=reconciliation") });

  // ?new=schedule deep-link from the command palette
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("new") === "schedule") setScheduleOpen(true);
  }, []);

  const provision = useMutation({
    mutationFn: () => api.post("/api/v1/treasury", { action: "provision", label: "Operations treasury" }),
    onSuccess: () => {
      feedbackTone("confirm");
      toast("ok", "Treasury provisioned", "Stellar testnet account created, funded by friendbot. Attestation key also provisioned.");
      qc.invalidateQueries({ queryKey: ["treasury"] });
    },
    onError: (e) => toast("err", "Provisioning failed", (e as ApiError).message),
  });

  const cancelScheduled = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/treasury?id=${id}`),
    onSuccess: () => {
      toast("ok", "Scheduled payment cancelled", "The forecast updates immediately.");
      qc.invalidateQueries({ queryKey: ["scheduled"] });
      qc.invalidateQueries({ queryKey: ["forecast"] });
    },
    onError: (e) => toast("err", "Cancel failed", (e as ApiError).message),
  });

  const maxNet = forecast.data
    ? Math.max(...forecast.data.points.map((p) => Number(BigInt(p.netMinor))), 1)
    : 1;

  return (
    <div>
      <PageHeader
        glyph="treasury"
        breadcrumb="Capital"
        title="Treasury"
        subtitle="On-chain balances observed from Horizon, internal projections, exposure and forecast — each labeled for what it is"
        actions={
          <>
            <a href="/api/v1/export/ledger" download className="inline-flex">
              <Button variant="ghost" size="sm" glyph="evidence">Export ledger</Button>
            </a>
            <Button variant="ghost" glyph="bell" onClick={() => setScheduleOpen(true)}>Schedule payment</Button>
            {!treasury.data?.balances.some((b) => b.kind === "OPERATIONS") && (
              <Button glyph="treasury" loading={provision.isPending} onClick={() => provision.mutate()}>Provision treasury</Button>
            )}
          </>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <Stat label="On-chain balance" value={treasury.data ? fromMinor(treasury.data.balances.reduce((a, b) => (BigInt(a) + BigInt(b.onChainMinor)).toString(), "0"), "XLM") : "—"} unit="XLM" glyph="treasury" accent="plasma" detail="Observed live from Stellar Horizon" />
        <Stat label="Internal projection" value={treasury.data?.projectionDisplay.split(" ")[0] ?? "—"} unit="XLM" glyph="intelligence" accent="ion" detail="On-chain minus unsubmitted instructions" />
        <Stat label="Buyer exposure" value={treasury.data?.exposureDisplay.split(" ")[0] ?? "—"} unit="XLM" glyph="liquidity" accent="solar" detail="Outstanding milestone allocations where you are buyer" />
        <Stat label="Escrow accounts" value={String(treasury.data?.escrows.length ?? 0)} glyph="escrow" accent="nebula" detail="Program funds held on Stellar" />
      </div>

      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-4">
          <Panel title="Cash-flow forecast (30 days)" glyph="intelligence" subtitle={`Deterministic projection from scheduled payments and obligations due${forecast.data?.oracle ? ` · XLM oracle ${forecast.data.oracle.price} via ${forecast.data.oracle.source} at ${new Date(forecast.data.oracle.fetchedAt).toLocaleTimeString()}` : " · oracle not configured"}`}>
            {treasury.error && <ErrorNote message="Treasury failed to load" detail={treasury.error.message} />}
            {forecast.isLoading ? <Skeleton h={180} /> : (
              <>
                <div className="flex items-end gap-[3px] h-[150px] px-1">
                  {forecast.data?.points.map((p, i) => {
                    const net = Number(BigInt(p.netMinor));
                    const h = Math.max(2, (net / maxNet) * 140);
                    const outflow = Number(BigInt(p.outflowMinor)) > 0;
                    return (
                      <div key={p.day} className="flex-1 flex flex-col justify-end group relative" style={{ minHeight: 8 }}>
                        <div
                          className={`rounded-t-sm transition-all ${outflow ? "bg-gradient-to-t from-[#9B83FF33] to-[#DCB264]" : "bg-gradient-to-t from-[#121710] to-[#58D9A0]"}`}
                          style={{ height: h }}
                        />
                        <span className="absolute -top-6 left-1/2 -translate-x-1/2 hidden group-hover:block whitespace-nowrap text-[10px] panel px-2 py-1 z-10 mono">
                          {p.day}: net {formatMinor(p.netMinor, "XLM")}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <MethodologyNote source="Scheduled payments + obligation due dates" freshness="Live query" methodology={forecast.data?.methodology ?? ""} />
              </>
            )}
          </Panel>
          <Panel title="Accounts" glyph="treasury" subtitle="Platform-custodial testnet accounts; production uses delegated authorization">
            {treasury.data?.balances.length === 0 ? (
              <EmptyState glyph="treasury" title="No accounts provisioned" detail="Provision a treasury to receive a friendbot-funded testnet account." />
            ) : (
              <div className="flex flex-col gap-2">
                {treasury.data?.balances.map((b) => (
                  <div key={b.address} className="flex items-center justify-between rounded-[10px] border border-[rgba(151,161,139,0.14)] px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-[13px] text-[#F5F2E8]">{b.label} <span className="chip chip-neutral ml-2">{b.kind}</span></p>
                      <p className="mt-0.5"><MonoId value={b.address} display={10} /></p>
                    </div>
                    <span className="tabular text-[14px] text-[#58D9A0]">{b.onChainDisplay}</span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
        <div className="flex flex-col gap-4">
          <Panel title="Scheduled payments" glyph="bell" subtitle="Feeds the forecast — execution still requires authorization">
            {scheduled.data?.scheduled.length === 0 ? (
              <p className="text-[12px] text-[#6E7A62]">Nothing scheduled yet.</p>
            ) : (
              <div className="flex flex-col gap-2 max-h-56 overflow-y-auto">
                {scheduled.data?.scheduled.filter((s) => s.status === "SCHEDULED").map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] rounded-[10px] border border-[rgba(151,161,139,0.12)] px-3 py-2">
                    <span className="text-[#F5F2E8] truncate flex-1 min-w-[120px]">{s.label}</span>
                    <span className="tabular text-[#DCB264]">{formatMinor(s.amountMinor, s.assetCode)} {s.assetCode}</span>
                    <Countdown to={s.dueAt} />
                    <Button size="sm" variant="danger" glyph="close" loading={cancelScheduled.isPending} onClick={() => cancelScheduled.mutate(s.id)}>Cancel</Button>
                  </div>
                ))}
              </div>
            )}
          </Panel>
          <Panel title="Reconciliation status" glyph="audit" subtitle="Internal ledger ↔ Horizon observations">
            <div className="grid grid-cols-3 gap-2 mb-2">
              <div className="panel px-2.5 py-2 text-center"><p className="tabular font-display text-[17px] text-[#62C795]">{recon.data?.matched ?? 0}</p><p className="text-[10px] text-[#6E7A62]">matched</p></div>
              <div className="panel px-2.5 py-2 text-center"><p className={`tabular font-display text-[17px] ${(recon.data?.unmatched ?? 0) > 0 ? "text-[#E4656F]" : "text-[#C8CCBB]"}`}>{recon.data?.unmatched ?? 0}</p><p className="text-[10px] text-[#6E7A62]">unmatched</p></div>
              <div className="panel px-2.5 py-2 text-center"><p className={`tabular font-display text-[17px] ${(recon.data?.missing ?? 0) > 0 ? "text-[#DFA84E]" : "text-[#C8CCBB]"}`}>{recon.data?.missing ?? 0}</p><p className="text-[10px] text-[#6E7A62]">missing</p></div>
            </div>
            {recon.data?.healthy && <p className="text-[11px] text-[#62C795]">All internal records reconcile with on-chain observations.</p>}
          </Panel>
          <Panel title="Exposure by counterparty" glyph="liquidity">
            <TreasuryExposureMap counterparties={intel.data?.exposureByCounterparty ?? []} exposureDisplay={treasury.data?.exposureDisplay} />
            <MethodologyNote source="Obligation registry" freshness="Live" methodology="Sum of unpaid milestone allocations per supplier across funded agreements where this organization is buyer." />
          </Panel>
          <Panel title="Escrow holdings" glyph="escrow">
            <div className="flex flex-col gap-2">
              {treasury.data?.escrows.length === 0 && <p className="text-[12px] text-[#6E7A62]">No escrow yet.</p>}
              {treasury.data?.escrows.map((e) => (
                <div key={e.id} className="flex items-center justify-between text-[12px] px-3 py-2 rounded-[10px] border border-[rgba(151,161,139,0.12)]">
                  <span className="mono text-[10.5px] text-[#6E7A62]">{e.agreement.reference}</span>
                  <span className="tabular text-[#58D9A0]">{formatMinor((BigInt(e.fundedMinor) - BigInt(e.releasedMinor) - BigInt(e.refundedMinor) < 0n ? 0n : BigInt(e.fundedMinor) - BigInt(e.releasedMinor) - BigInt(e.refundedMinor)).toString(), "XLM")} XLM held</span>
                </div>
              ))}
            </div>
          </Panel>
          <Panel title="Ledger honesty" glyph="shield">
            <p className="text-[12px] text-[#97A18B] leading-relaxed">{treasury.data?.disclosure}</p>
          </Panel>
        </div>
      </div>

      <ScheduleDialog open={scheduleOpen} onClose={() => setScheduleOpen(false)} />
    </div>
  );
}

function ScheduleDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ label: "", amount: "", dueAt: "" });
  const create = useMutation({
    mutationFn: () => api.post("/api/v1/treasury/schedule", { label: form.label, amountMinor: toMinor(form.amount || "0"), dueAt: new Date(form.dueAt).toISOString(), agreementId: "" }),
    onSuccess: () => {
      toast("ok", "Payment scheduled", "It now feeds the deterministic cash-flow forecast.");
      qc.invalidateQueries({ queryKey: ["forecast"] });
      onClose();
    },
    onError: (e) => toast("err", "Scheduling failed", (e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="Schedule payment" description="Scheduled payments feed the treasury forecast; execution still requires authorization.">
      <div className="flex flex-col gap-3.5">
        <Field label="Label"><Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="Warehouse lease — January" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (XLM)"><Input type="number" step="0.0000001" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          <Field label="Due date"><Input type="date" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} /></Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="bell" loading={create.isPending} disabled={!form.label || !form.amount || !form.dueAt} onClick={() => create.mutate()}>Schedule</Button>
        </div>
      </div>
    </Dialog>
  );
}
