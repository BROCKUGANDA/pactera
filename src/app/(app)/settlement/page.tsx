"use client";

// Settlement — escrow accounts, instructions with settlement pulses, receipts,
// reconciliation. On-chain truth is always linked; internal state never
// claims money moved without a Horizon-observed transaction.

import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, StateChip, Skeleton, EmptyState, MonoId, Rise, OkNote, Stat, ErrorNote } from "@/components/ui";
import { SettlementPulse, VerificationScorecard } from "@/components/widgets";
import { TransactionInspector, IntegrationHealthMonitor } from "@/components/widgets2";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { Countdown, timeAgo } from "@/components/bits";
import { formatMinor } from "@/lib/money";
import { executorLabel } from "@/lib/labels";

interface Escrow {
  id: string; address: string; status: string; fundedMinor: string; releasedMinor: string; refundedMinor: string; executor: string;
  agreement: { reference: string; title: string; status: string; buyerOrg: { name: string }; supplierOrg: { name: string } };
}
interface Instruction {
  id: string; direction: string; amountMinor: string; status: string; statusReason: string; txHash: string; createdAt: string; confirmedAt?: string; attempts: number;
  obligation?: { key: string; title: string } | null;
  agreement: { reference: string; title: string };
  receipt?: { txHash: string; ledger: number; fromAddress: string; toAddress: string; memo: string; issuedAt: string } | null;
}
interface Reconciliation {
  entries: { id: string; txHash: string; direction: string; amountMinor: string; status: string; note: string; observedAt: string }[];
  matched: number; unmatched: number; missing: number; healthy: boolean;
}

export default function SettlementPage() {
  const qc = useQueryClient();
  const [dirFilter, setDirFilter] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const escrows = useQuery<{ escrows: Escrow[] }>({ queryKey: ["escrows"], queryFn: () => api.get("/api/v1/settlement") });
  const instructions = useQuery<{ instructions: Instruction[] }>({ queryKey: ["instructions"], queryFn: () => api.get("/api/v1/instructions"), refetchInterval: 20000 });
  const recon = useQuery<Reconciliation>({ queryKey: ["recon"], queryFn: () => api.get("/api/v1/treasury?view=reconciliation") });

  const filtered = useMemo(() => {
    const all = instructions.data?.instructions ?? [];
    return all.filter((ins) =>
      (dirFilter === "ALL" || ins.direction === dirFilter) &&
      (statusFilter === "ALL" || ins.status === statusFilter)
    );
  }, [instructions.data, dirFilter, statusFilter]);

  const stats = useMemo(() => {
    const all = instructions.data?.instructions ?? [];
    const settled = all.filter((i) => i.status === "CONFIRMED");
    const volume = settled.reduce((sum, i) => sum + BigInt(i.amountMinor), 0n);
    const latencies = settled
      .filter((i) => i.confirmedAt)
      .map((i) => (new Date(i.confirmedAt!).getTime() - new Date(i.createdAt).getTime()) / 1000);
    return {
      volume: formatMinor(volume.toString(), "XLM"),
      confirmed: settled.length,
      failed: all.filter((i) => i.status === "FAILED").length,
      pending: all.filter((i) => ["CREATED", "AUTHORIZED", "SUBMITTED", "PENDING"].includes(i.status)).length,
      avgLatency: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
    };
  }, [instructions.data]);

  const reconcile = useMutation({
    mutationFn: (e: Escrow) => api.post("/api/v1/settlement/reconcile", { escrowAddress: e.address, agreementId: "" }),
    onError: (e) => toast("err", "Reconciliation needs the agreement id", (e as ApiError).message),
  });

  return (
    <div>
      <PageHeader
        glyph="escrow"
        breadcrumb="Settlement Engine"
        title="Escrow & Settlement"
        subtitle="Milestone releases, refunds, receipts and reconciliation — every instruction carries an explicit state machine"
        actions={
          <a href="/api/v1/export/instructions" download className="inline-flex">
            <Button variant="ghost" size="sm" glyph="evidence">Export ledger</Button>
          </a>
        }
      />

      {/* Settlement KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Stat label="Settled volume" value={stats.volume} unit="XLM" glyph="settlement" accent="plasma" detail="Confirmed on-chain instructions" />
        <Stat label="Confirmed" value={String(stats.confirmed)} glyph="check" accent="plasma" detail="Horizon-observed" />
        <Stat label="In flight" value={String(stats.pending)} glyph="pulse" accent="solar" detail="Awaiting confirmation" />
        <Stat label="Failed" value={String(stats.failed)} glyph="warning" accent="danger" detail={stats.avgLatency ? `Avg confirmation ${stats.avgLatency}s` : "Funds preserved, retry available"} />
      </div>

      {/* Instruction filters */}
      <div className="flex flex-wrap gap-1.5 mb-5">
        {["ALL", "FUND", "RELEASE", "REFUND"].map((s) => (
          <button key={s} onClick={() => setDirFilter(s)} className={`chip ${dirFilter === s ? "chip-ready" : "chip-muted"}`}>{s.toLowerCase()}</button>
        ))}
        <span className="w-px bg-[rgba(151,161,139,0.2)] mx-1" />
        {["ALL", "CONFIRMED", "PENDING", "AUTHORIZED", "FAILED"].map((s) => (
          <button key={s} onClick={() => setStatusFilter(s)} className={`chip ${statusFilter === s ? "chip-verified" : "chip-muted"}`}>{s.toLowerCase()}</button>
        ))}
      </div>

      <div className="grid lg:grid-cols-2 gap-4 mb-6">
        <Panel title="Escrow accounts" glyph="escrow" subtitle="Stellar accounts holding program funds">
          {escrows.error && <ErrorNote message="Escrow accounts failed to load" detail={escrows.error.message} />}
          {escrows.isLoading ? <Skeleton h={120} /> : escrows.data?.escrows.length === 0 ? (
            <EmptyState glyph="escrow" title="No escrow accounts" detail="Provision escrow from an accepted agreement to fund it on testnet." />
          ) : (
            <div className="flex flex-col gap-2.5">
              {escrows.data?.escrows.map((e) => (
                <div key={e.id} className="rounded-[10px] border border-[rgba(151,161,139,0.14)] px-4 py-3">
                  <div className="flex items-center justify-between">
                    <div className="min-w-0">
                      <p className="mono text-[10.5px] text-[#6E7A62]">{e.agreement.reference}</p>
                      <p className="text-[13px] text-[#F5F2E8] truncate">{e.agreement.title}</p>
                    </div>
                    <StateChip state={e.status} />
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
                    <span className="text-[#6E7A62]">Funded <span className="tabular text-[#58D9A0]">{formatMinor(e.fundedMinor, "XLM")}</span></span>
                    <span className="text-[#6E7A62]">Released <span className="tabular text-[#62C795]">{formatMinor(e.releasedMinor, "XLM")}</span></span>
                    <span className="text-[#6E7A62]">Refunded <span className="tabular text-[#DCB264]">{formatMinor(e.refundedMinor, "XLM")}</span></span>
                  </div>
                  <p className="mt-1.5"><MonoId value={e.address} display={10} /> <span className="text-[10.5px] text-[#6E7A62]">· {executorLabel(e.executor)}</span></p>
                </div>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Reconciliation" glyph="audit" subtitle="Internal ledger ↔ Horizon observations">
          {recon.isLoading ? <Skeleton h={120} /> : (
            <>
              <div className="grid grid-cols-3 gap-2 mb-3">
                <div className="panel px-3 py-2.5 text-center"><p className="tabular font-display text-[20px] text-[#62C795]">{recon.data?.matched ?? 0}</p><p className="text-[10.5px] text-[#6E7A62]">matched</p></div>
                <div className="panel px-3 py-2.5 text-center"><p className={`tabular font-display text-[20px] ${(recon.data?.unmatched ?? 0) > 0 ? "text-[#E4656F]" : "text-[#C8CCBB]"}`}>{recon.data?.unmatched ?? 0}</p><p className="text-[10.5px] text-[#6E7A62]">unmatched</p></div>
                <div className="panel px-3 py-2.5 text-center"><p className={`tabular font-display text-[20px] ${(recon.data?.missing ?? 0) > 0 ? "text-[#DFA84E]" : "text-[#C8CCBB]"}`}>{recon.data?.missing ?? 0}</p><p className="text-[10.5px] text-[#6E7A62]">missing on-chain</p></div>
              </div>
              {recon.data?.healthy ? <OkNote message="Every internal financial record reconciles with observed on-chain movement." /> : (
                <p className="text-[11.5px] text-[#DFA84E]">Differences detected — inspect entries below. Reconciliation runs per escrow from the agreement workspace.</p>
              )}
              <div className="mt-3 flex flex-col gap-1.5 max-h-44 overflow-y-auto">
                {recon.data?.entries.slice(0, 12).map((en) => (
                  <div key={en.id} className="flex items-center gap-2 text-[11.5px]">
                    <StateChip state={en.status === "MATCHED" ? "CONFIRMED" : en.status === "UNMATCHED" ? "FAILED" : "PENDING"} />
                    <MonoId value={en.txHash} display={8} />
                    <span className="tabular text-[#97A18B]">{formatMinor(en.amountMinor, "XLM")} XLM</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </Panel>
      </div>

      <Panel title="Settlement instructions" glyph="pulse" subtitle="Created → Authorized → Submitted → Confirming → Confirmed — with idempotent retry on failure">
        {instructions.isLoading ? <Skeleton h={160} /> : instructions.data?.instructions.length === 0 ? (
          <EmptyState glyph="settlement" title="No instructions yet" detail="Funding and release instructions appear here with live settlement pulses." />
        ) : filtered.length === 0 ? (
          <EmptyState glyph="search" title="No instructions match the filters" detail="Clear a filter to see the full settlement trail." />
        ) : (
          <div className="flex flex-col gap-3">
            {filtered.map((ins, i) => (
              <Rise key={ins.id} i={i}>
                <div className="rounded-[12px] border border-[rgba(151,161,139,0.14)] bg-[rgba(11,14,9,0.5)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={`chip ${ins.direction === "FUND" ? "chip-ready" : ins.direction === "REFUND" ? "chip-hold" : "chip-verified"}`}>
                        <Glyph name={ins.direction === "FUND" ? "escrow" : ins.direction === "REFUND" ? "liquidity" : "settlement"} size={12} />
                        {ins.direction}{ins.obligation ? ` · ${ins.obligation.key}` : ""}
                      </span>
                      <span className="tabular text-[14px] text-[#F5F2E8]">{formatMinor(ins.amountMinor, "XLM")} XLM</span>
                      <span className="mono text-[10.5px] text-[#6E7A62]">{ins.agreement.reference}</span>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <span className="text-[10.5px] text-[#6E7A62]">{timeAgo(ins.createdAt)}</span>
                      <StateChip state={ins.status} pulse={["SUBMITTED", "PENDING", "AUTHORIZED"].includes(ins.status)} />
                    </div>
                  </div>
                  <SettlementPulse status={ins.status} txHash={ins.txHash || undefined} executor={executorLabel("native-escrow")} />
                  {ins.receipt && (
                    <div className="mt-3">
                      <TransactionInspector txHash={ins.receipt.txHash} ledger={ins.receipt.ledger} amountMinor={ins.amountMinor} assetCode="XLM" from={ins.receipt.fromAddress} to={ins.receipt.toAddress} memo={ins.receipt.memo} issuedAt={ins.receipt.issuedAt} />
                    </div>
                  )}
                </div>
              </Rise>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
