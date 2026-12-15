"use client";

// Settlement — escrow accounts, instructions with settlement pulses, receipts,
// reconciliation. On-chain truth is always linked; internal state never
// claims money moved without a Horizon-observed transaction.

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, StateChip, Skeleton, EmptyState, MonoId, Rise, OkNote } from "@/components/ui";
import { SettlementPulse, VerificationScorecard } from "@/components/widgets";
import { TransactionInspector, IntegrationHealthMonitor } from "@/components/widgets2";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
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
  const escrows = useQuery<{ escrows: Escrow[] }>({ queryKey: ["escrows"], queryFn: () => api.get("/api/v1/settlement") });
  const instructions = useQuery<{ instructions: Instruction[] }>({ queryKey: ["instructions"], queryFn: () => api.get("/api/v1/instructions"), refetchInterval: 20000 });
  const recon = useQuery<Reconciliation>({ queryKey: ["recon"], queryFn: () => api.get("/api/v1/treasury?view=reconciliation") });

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
      />

      <div className="grid lg:grid-cols-2 gap-4 mb-6">
        <Panel title="Escrow accounts" glyph="escrow" subtitle="Stellar accounts holding program funds">
          {escrows.isLoading ? <Skeleton h={120} /> : escrows.data?.escrows.length === 0 ? (
            <EmptyState glyph="escrow" title="No escrow accounts" detail="Provision escrow from an accepted agreement to fund it on testnet." />
          ) : (
            <div className="flex flex-col gap-2.5">
              {escrows.data?.escrows.map((e) => (
                <div key={e.id} className="rounded-[10px] border border-[rgba(124,141,176,0.14)] px-4 py-3">
                  <div className="flex items-center justify-between">
                    <div className="min-w-0">
                      <p className="mono text-[10.5px] text-[#55648A]">{e.agreement.reference}</p>
                      <p className="text-[13px] text-[#F2F6FF] truncate">{e.agreement.title}</p>
                    </div>
                    <StateChip state={e.status} />
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
                    <span className="text-[#55648A]">Funded <span className="tabular text-[#27D7B0]">{formatMinor(e.fundedMinor, "XLM")}</span></span>
                    <span className="text-[#55648A]">Released <span className="tabular text-[#35C995]">{formatMinor(e.releasedMinor, "XLM")}</span></span>
                    <span className="text-[#55648A]">Refunded <span className="tabular text-[#F2BC68]">{formatMinor(e.refundedMinor, "XLM")}</span></span>
                  </div>
                  <p className="mt-1.5"><MonoId value={e.address} display={10} /> <span className="text-[10.5px] text-[#55648A]">· {executorLabel(e.executor)}</span></p>
                </div>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Reconciliation" glyph="audit" subtitle="Internal ledger ↔ Horizon observations">
          {recon.isLoading ? <Skeleton h={120} /> : (
            <>
              <div className="grid grid-cols-3 gap-2 mb-3">
                <div className="panel px-3 py-2.5 text-center"><p className="tabular font-display text-[20px] text-[#35C995]">{recon.data?.matched ?? 0}</p><p className="text-[10.5px] text-[#55648A]">matched</p></div>
                <div className="panel px-3 py-2.5 text-center"><p className={`tabular font-display text-[20px] ${(recon.data?.unmatched ?? 0) > 0 ? "text-[#FF647C]" : "text-[#B8C4DE]"}`}>{recon.data?.unmatched ?? 0}</p><p className="text-[10.5px] text-[#55648A]">unmatched</p></div>
                <div className="panel px-3 py-2.5 text-center"><p className={`tabular font-display text-[20px] ${(recon.data?.missing ?? 0) > 0 ? "text-[#F3B84F]" : "text-[#B8C4DE]"}`}>{recon.data?.missing ?? 0}</p><p className="text-[10.5px] text-[#55648A]">missing on-chain</p></div>
              </div>
              {recon.data?.healthy ? <OkNote message="Every internal financial record reconciles with observed on-chain movement." /> : (
                <p className="text-[11.5px] text-[#F3B84F]">Differences detected — inspect entries below. Reconciliation runs per escrow from the agreement workspace.</p>
              )}
              <div className="mt-3 flex flex-col gap-1.5 max-h-44 overflow-y-auto">
                {recon.data?.entries.slice(0, 12).map((en) => (
                  <div key={en.id} className="flex items-center gap-2 text-[11.5px]">
                    <StateChip state={en.status === "MATCHED" ? "CONFIRMED" : en.status === "UNMATCHED" ? "FAILED" : "PENDING"} />
                    <MonoId value={en.txHash} display={8} />
                    <span className="tabular text-[#7C8DB0]">{formatMinor(en.amountMinor, "XLM")} XLM</span>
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
        ) : (
          <div className="flex flex-col gap-3">
            {instructions.data?.instructions.map((ins, i) => (
              <Rise key={ins.id} i={i}>
                <div className="rounded-[12px] border border-[rgba(124,141,176,0.14)] bg-[rgba(8,11,22,0.5)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={`chip ${ins.direction === "FUND" ? "chip-ready" : ins.direction === "REFUND" ? "chip-hold" : "chip-verified"}`}>
                        <Glyph name={ins.direction === "FUND" ? "escrow" : ins.direction === "REFUND" ? "liquidity" : "settlement"} size={12} />
                        {ins.direction}{ins.obligation ? ` · ${ins.obligation.key}` : ""}
                      </span>
                      <span className="tabular text-[14px] text-[#F2F6FF]">{formatMinor(ins.amountMinor, "XLM")} XLM</span>
                      <span className="mono text-[10.5px] text-[#55648A]">{ins.agreement.reference}</span>
                    </div>
                    <StateChip state={ins.status} pulse={["SUBMITTED", "PENDING", "AUTHORIZED"].includes(ins.status)} />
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
