"use client";

// Agreement detail — the proof-carrying transaction surface.
// Obligation graph, evidence bundles, authorization gates, settlement actions,
// dispute workflow, receipts and activity — everything connected.

import React, { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, StateChip, Skeleton, ErrorNote, OkNote, Field, Input, Textarea, Select, Dialog, Rise, MonoId, EmptyState } from "@/components/ui";
import { ObligationGraph, SettlementPulse, VerificationScorecard, ProofConstellation } from "@/components/widgets";
import { TransactionInspector, ActivityTimeline } from "@/components/widgets2";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { ScoreRing, CopyButton, Countdown } from "@/components/bits";
import { feedbackTone } from "@/lib/stores";
import { formatMinor } from "@/lib/money";
import { executorLabel } from "@/lib/labels";

interface AgreementDetail {
  agreement: {
    id: string; reference: string; title: string; description: string; status: string; statusReason: string;
    totalMinor: string; currency: string; revision: number; executor: string;
    expiryAt?: string | null;
    buyerOrg: { id: string; name: string }; supplierOrg: { id: string; name: string }; verifierOrg?: { id: string; name: string } | null;
    obligations: {
      id: string; key: string; title: string; description: string; kind: string; status: string; statusReason: string;
      allocationMinor: string; releasedMinor: string; dependsOn: string; evidenceReq: string; dueAt?: string;
    }[];
    escrow: { id: string; address: string; status: string; fundedMinor: string; releasedMinor: string; refundedMinor: string; executor: string } | null;
    instructions: {
      id: string; direction: string; amountMinor: string; status: string; statusReason: string; txHash: string;
      obligation?: { key: string } | null; createdAt: string; confirmedAt?: string; idempotencyKey: string;
      receipt?: { txHash: string; ledger: number; fromAddress: string; toAddress: string; memo: string; issuedAt: string } | null;
    }[];
  };
  activity: { events: { id: string; topic: string; createdAt: string; payload: Record<string, unknown>; aggregateType?: string }[] };
  bundles: {
    id: string; name: string; status: string; completeness: number; obligationId: string;
    obligation: { key: string; title: string };
    evidences: { id: string; kind: string; title: string; status: string; contentHash: string; requirementKey: string; issuerOrgId: string; content: string }[];
  }[];
  revisions: { id: string; revision: number; changeNote: string; createdAt: string }[];
}

export default function AgreementDetailPage() {
  const params = useParams<{ id: string }>();
  const qc = useQueryClient();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [evidenceFor, setEvidenceFor] = useState<string | null>(null);
  const [revisionsOpen, setRevisionsOpen] = useState(false);

  const { data, isLoading, error } = useQuery<AgreementDetail>({
    queryKey: ["agreement", params.id],
    queryFn: () => api.get(`/api/v1/agreements/${params.id}`),
    refetchInterval: 15000,
  });

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api.post(path, body),
    onSuccess: (r, v) => {
      feedbackTone("confirm");
      const res = r as Record<string, unknown>;
      toast(
        "ok",
        actionLabel(v.path),
        res.txHash ? `Stellar testnet tx ${String(res.txHash).slice(0, 18)}…` : typeof res.status === "string" ? `State: ${res.status}` : undefined
      );
      qc.invalidateQueries({ queryKey: ["agreement", params.id] });
      qc.invalidateQueries({ queryKey: ["agreements"] });
    },
    onError: (e) => {
      feedbackTone("error");
      const apiErr = e as ApiError;
      const checks = (apiErr.details as { checks?: { name: string; passed: boolean; detail: string }[] })?.checks;
      toast("err", actionLabel(apiErr.message.includes("eligible") ? "settlement.ineligible" : "action"), apiErr.message + (checks ? ` — failed: ${checks.filter((c) => !c.passed).map((c) => c.name).join(", ")}` : ""));
    },
  });

  const eligibility = useQuery<{ eligible: boolean; checks: { name: string; passed: boolean; detail: string }[] }>({
    queryKey: ["eligibility", selectedKey],
    queryFn: () => api.post("/api/v1/settlement/eligibility", { obligationId: data!.agreement.obligations.find((o) => o.key === selectedKey)!.id }),
    enabled: !!data && !!selectedKey,
  });

  // Settlement fee disclosure — same figure the settlement engine enforces.
  const health = useQuery<{ settlementFeeBps: number }>({
    queryKey: ["health"],
    queryFn: () => api.get("/api/v1/public/health"),
    staleTime: 60_000,
  });
  const feeBps = health.data?.settlementFeeBps ?? 0;

  if (isLoading) return <Skeleton h={400} />;
  if (error || !data) return <ErrorNote message="Agreement unavailable" detail={(error as Error)?.message} />;

  const a = data.agreement;
  const obligations = a.obligations.map((o) => ({
    id: o.id, key: o.key, title: o.title, status: o.status,
    allocationMinor: o.allocationMinor, dependsOn: JSON.parse(o.dependsOn || "[]") as string[],
  }));
  const selected = a.obligations.find((o) => o.key === selectedKey);
  const selectedBundles = data.bundles.filter((b) => selected && b.obligationId === selected.id);
  const escrowRemaining = a.escrow ? formatMinor(BigInt(a.escrow.fundedMinor) - BigInt(a.escrow.releasedMinor) - BigInt(a.escrow.refundedMinor) < 0n ? "0" : (BigInt(a.escrow.fundedMinor) - BigInt(a.escrow.releasedMinor) - BigInt(a.escrow.refundedMinor)).toString(), "XLM") : null;
  const isBuyer = true; // role-driven actions resolved server-side; UI affordances assume admin/buyer workspace

  const milestones = a.obligations.filter((o) => o.kind === "PAYMENT_MILESTONE");

  // Agreement health — computed from real obligation state, not vibes.
  const all = a.obligations;
  const healthScore = all.length === 0 ? 0 : Math.round(
    (all.reduce((sum, o) => {
      if (o.status === "RELEASED") return sum + 1;
      if (["VERIFIED", "AUTHORIZED"].includes(o.status)) return sum + 0.85;
      if (["IN_REVIEW", "EVIDENCE_SUBMITTED"].includes(o.status)) return sum + 0.6;
      if (o.status === "READY" || o.status === "IN_PROGRESS") return sum + 0.4;
      if (o.status === "DISPUTED") return sum + 0.1;
      return sum + 0.25;
    }, 0) / all.length) * 100
  );
  const healthAccent = healthScore >= 80 ? "#58D9A0" : healthScore >= 50 ? "#DCB264" : "#E4656F";

  return (
    <div>
      <PageHeader
        glyph="agreement"
        breadcrumb="Agreement Studio"
        title={`${a.reference} · ${a.title}`}
        subtitle={`Rev ${a.revision} · ${formatMinor(a.totalMinor, a.currency)} ${a.currency} · ${a.buyerOrg.name} → ${a.supplierOrg.name}${a.verifierOrg ? ` · verifier ${a.verifierOrg.name}` : ""}`}
        actions={
          <>
            <StateChip state={a.status} pulse={["EVIDENCE_SUBMITTED", "IN_REVIEW", "AUTHORIZED", "PENDING_ACCEPTANCE"].includes(a.status)} />
            {a.expiryAt && a.status !== "COMPLETED" && a.status !== "CANCELLED" && <Countdown to={a.expiryAt} label="expired" />}
            <Button size="sm" variant="ghost" glyph="audit" onClick={() => setRevisionsOpen(true)}>Revisions ({data.revisions.length})</Button>
            <Button size="sm" variant="ghost" glyph="dispute" onClick={() => setDisputeOpen(true)}>Open dispute</Button>
          </>
        }
      />

      {a.statusReason && (
        <Rise className="mb-4"><OkNote message={a.statusReason} /></Rise>
      )}

      {/* Lifecycle actions */}
      <div className="panel panel-glow px-5 py-4 mb-6 flex flex-wrap items-center gap-2.5">
        <span className="text-[11px] font-semibold tracking-[0.12em] uppercase text-[#6E7A62] mr-1">Lifecycle</span>
        <LifecycleActions a={a} onAct={(path, body) => act.mutate({ path, body })} busy={act.isPending} />
        <span className="flex-1" />
        <span className="text-[11px] text-[#6E7A62]">{executorLabel(a.executor)}</span>
      </div>

      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-4">
          {/* Obligation graph */}
          <Panel title="Obligation graph" glyph="orbit" subtitle="Click a milestone to inspect evidence and settlement state">
            <ObligationGraph obligations={obligations} selectedKey={selectedKey ?? undefined} onSelect={setSelectedKey} />
            <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div className="panel px-3 py-2"><span className="text-[#6E7A62]">Escrow funded</span><p className="tabular text-[#58D9A0]">{a.escrow ? `${formatMinor(a.escrow.fundedMinor, "XLM")} XLM` : "—"}</p></div>
              <div className="panel px-3 py-2"><span className="text-[#6E7A62]">Released</span><p className="tabular text-[#62C795]">{a.escrow ? `${formatMinor(a.escrow.releasedMinor, "XLM")} XLM` : "—"}</p></div>
              <div className="panel px-3 py-2"><span className="text-[#6E7A62]">Remaining</span><p className="tabular text-[#DCB264]">{escrowRemaining ? `${escrowRemaining} XLM` : "—"}</p></div>
              <div className="panel px-3 py-2"><span className="text-[#6E7A62]">Escrow</span><p className="mono text-[10.5px] text-[#82AEDC]">{a.escrow ? `${a.escrow.address.slice(0, 10)}…` : "not provisioned"}</p></div>
            </div>
          </Panel>

          {/* Selected obligation inspector */}
          {selected && (
            <Rise>
              <Panel title={`${selected.key} — ${selected.title}`} glyph="obligation" subtitle={`${formatMinor(selected.allocationMinor, "XLM")} XLM allocation · ${selected.status}`}>
                <div className="grid lg:grid-cols-2 gap-4">
                  <div className="flex flex-col gap-3">
                    <p className="text-[12.5px] text-[#C8CCBB]">{selected.description || "No acceptance conditions recorded."}</p>
                    {selected.statusReason && <p className="text-[11.5px] text-[#97A18B]">{selected.statusReason}</p>}
                    <EvidenceReqs reqs={JSON.parse(selected.evidenceReq || "[]")} bundles={selectedBundles} onOpenSubmit={() => setEvidenceFor(selected.id)} />
                    <ObligationActions
                      selected={selected}
                      bundles={selectedBundles}
                      eligibility={eligibility.data}
                      onAct={(path, body) => act.mutate({ path, body })}
                      busy={act.isPending}
                    />
                  </div>
                  <div>
                    <p className="field-label">Proof constellation</p>
                    <ProofConstellation
                      items={(selectedBundles.flatMap((b) => b.evidences) ?? []).map((e) => ({
                        id: e.id, kind: e.kind, title: e.title, status: e.status, contentHash: e.contentHash, issuerOrgId: e.issuerOrgId, requirementKey: e.requirementKey,
                      }))}
                    />
                  </div>
                </div>
              </Panel>
            </Rise>
          )}

          {/* Instructions with settlement pulse */}
          <Panel title="Settlement instructions" glyph="settlement" subtitle="Every financial instruction with its explicit state machine — submission never marks money as moved">
            {a.instructions.length === 0 && <EmptyState glyph="settlement" title="No financial instructions yet" detail="Funding and release instructions appear here with their on-chain confirmation." />}
            <div className="flex flex-col gap-3">
              {a.instructions.map((ins) => (
                <div key={ins.id} className="rounded-[12px] border border-[rgba(151,161,139,0.14)] bg-[rgba(11,14,9,0.5)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2.5">
                      <span className={`chip ${ins.direction === "FUND" ? "chip-ready" : ins.direction === "REFUND" ? "chip-hold" : "chip-verified"}`}>
                        <Glyph name={ins.direction === "FUND" ? "escrow" : ins.direction === "REFUND" ? "liquidity" : "settlement"} size={12} />
                        {ins.direction}{ins.obligation ? ` · ${ins.obligation.key}` : ""}
                      </span>
                      <span className="tabular text-[14px] text-[#F5F2E8]">{formatMinor(ins.amountMinor, "XLM")} XLM</span>
                    </div>
                    <StateChip state={ins.status} pulse={["SUBMITTED", "PENDING", "AUTHORIZED"].includes(ins.status)} />
                  </div>
                  <SettlementPulse status={ins.status} txHash={ins.txHash || undefined} executor={executorLabel(a.executor)} />
                  {ins.direction === "RELEASE" && (
                    <p className="mt-2 text-[11px] text-[#97A18B] flex flex-wrap items-center gap-1.5">
                      <Glyph name="pulse" size={12} className="text-[#DCB264]" />
                      Settlement fee at current policy: <span className="tabular text-[#DCB264]">{formatMinor((BigInt(ins.amountMinor) * BigInt(feeBps) / 10000n).toString(), "XLM")} XLM</span> ({(feeBps / 100).toFixed(2)}%) · net to supplier <span className="tabular text-[#62C795]">{formatMinor((BigInt(ins.amountMinor) - BigInt(ins.amountMinor) * BigInt(feeBps) / 10000n).toString(), "XLM")} XLM</span>
                    </p>
                  )}
                  {ins.statusReason && ins.status === "FAILED" && <p className="mt-2 text-[11.5px] text-[#E4656F]">{ins.statusReason}</p>}
                  {ins.receipt && (
                    <div className="mt-3">
                      <TransactionInspector
                        txHash={ins.receipt.txHash}
                        ledger={ins.receipt.ledger}
                        amountMinor={ins.amountMinor}
                        assetCode="XLM"
                        from={ins.receipt.fromAddress}
                        to={ins.receipt.toAddress}
                        memo={ins.receipt.memo}
                        issuedAt={ins.receipt.issuedAt}
                        executor={executorLabel(a.executor)}
                      />
                    </div>
                  )}
                  {ins.status === "AUTHORIZED" && ins.direction !== "FUND" && (
                    <div className="mt-3 flex justify-end">
                      <Button size="sm" glyph="settlement" loading={act.isPending} onClick={() => act.mutate({ path: "/api/v1/settlement/execute-release", body: { instructionId: ins.id } })}>
                        Execute release on Stellar
                      </Button>
                    </div>
                  )}
                  {ins.status === "FAILED" && (
                    <div className="mt-3 flex justify-end">
                      <Button size="sm" variant="ghost" glyph="orbit" loading={act.isPending} onClick={() => ins.direction === "FUND"
                        ? act.mutate({ path: "/api/v1/settlement/execute-fund", body: { agreementId: a.id } })
                        : act.mutate({ path: "/api/v1/settlement/execute-release", body: { instructionId: ins.id } })}>
                        Retry submission (idempotent)
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Panel>
        </div>

        {/* Right column */}
        <div className="flex flex-col gap-4">
          <Panel title="Agreement health" glyph="pulse" subtitle="Weighted by obligation progress — released counts fully, disputes weigh most">
            <div className="flex items-center gap-5">
              <ScoreRing value={healthScore} accent={healthAccent} label="health" />
              <ul className="text-[12px] flex flex-col gap-1.5">
                <li className="flex justify-between gap-6"><span className="text-[#97A18B]">Obligations</span><span className="tabular text-[#F5F2E8]">{all.length}</span></li>
                <li className="flex justify-between gap-6"><span className="text-[#97A18B]">Released</span><span className="tabular text-[#62C795]">{all.filter((o) => o.status === "RELEASED").length}</span></li>
                <li className="flex justify-between gap-6"><span className="text-[#97A18B]">In verification</span><span className="tabular text-[#DCB264]">{all.filter((o) => ["IN_REVIEW", "EVIDENCE_SUBMITTED"].includes(o.status)).length}</span></li>
                <li className="flex justify-between gap-6"><span className="text-[#97A18B]">Disputed</span><span className="tabular text-[#E4656F]">{all.filter((o) => o.status === "DISPUTED").length}</span></li>
              </ul>
            </div>
          </Panel>
          {selected && eligibility.data && <VerificationScorecard checks={eligibility.data.checks} title={`Release eligibility — ${selected.key}`} />}
          <Panel title="Financial activity" glyph="pulse">
            <ActivityTimeline events={data.activity.events} max={10} />
          </Panel>
          <Panel title="Participants" glyph="counterparty">
            <div className="flex flex-col gap-2.5 text-[12.5px]">
              <Row label="Buyer" value={a.buyerOrg.name} glyph="organization" color="#E88A5C" />
              <Row label="Supplier" value={a.supplierOrg.name} glyph="organization" color="#58D9A0" />
              {a.verifierOrg && <Row label="Verifier" value={a.verifierOrg.name} glyph="verification" color="#B49BD9" />}
              {a.escrow && <Row label="Escrow (Stellar)" value={`${a.escrow.address.slice(0, 14)}…`} glyph="escrow" color="#DCB264" />}
            </div>
          </Panel>
        </div>
      </div>

      <SubmitEvidenceDialog obligationId={evidenceFor} requirements={selected?.evidenceReq ?? "[]"} onClose={() => setEvidenceFor(null)} />
      <DisputeDialog obligationId={selected?.id} onClose={() => setDisputeOpen(false)} open={disputeOpen} obligations={a.obligations} />
      <RevisionsDialog open={revisionsOpen} onClose={() => setRevisionsOpen(false)} revisions={data.revisions} />
    </div>
  );
}

// ── Revision history — full canonical snapshots, diffable audit trail ─────────
function RevisionsDialog({ open, onClose, revisions }: { open: boolean; onClose: () => void; revisions: { id: string; revision: number; changeNote: string; createdAt: string }[] }) {
  return (
    <Dialog open={open} onOpenChange={onClose} title="Revision history" description="Every amendment stores a canonical snapshot with a change note — the audit trail of who changed what, when.">
      {revisions.length === 0 ? (
        <p className="text-[12.5px] text-[#97A18B]">No revisions recorded — this agreement has never been amended.</p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {revisions.map((r) => (
            <li key={r.id} className="panel px-4 py-3 flex items-start gap-3">
              <span className="chip chip-neutral shrink-0">rev {r.revision}</span>
              <div className="min-w-0">
                <p className="text-[12.5px] text-[#F5F2E8]">{r.changeNote || "No change note recorded."}</p>
                <p className="text-[11px] text-[#6E7A62] mt-0.5">{new Date(r.createdAt).toLocaleString()}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function Row({ label, value, glyph, color }: { label: string; value: string; glyph: Parameters<typeof Glyph>[0]["name"]; color: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <Glyph name={glyph} size={15} className="shrink-0" />
      <span className="text-[#97A18B] w-28">{label}</span>
      <span className="text-[#F5F2E8] truncate">{value}</span>
    </div>
  );
}

function LifecycleActions({ a, onAct, busy }: { a: AgreementDetail["agreement"]; onAct: (path: string, body?: unknown) => void; busy: boolean }) {
  const steps: { label: string; path: string; body?: unknown; show: boolean; glyph: Parameters<typeof Glyph>[0]["name"] }[] = [
    { label: "Submit for acceptance", path: `/api/v1/agreements/${a.id}/submit`, show: a.status === "DRAFT", glyph: "authorization" },
    { label: "Accept as buyer", path: `/api/v1/agreements/${a.id}/accept`, show: a.status === "PENDING_ACCEPTANCE" || (a.status === "ACTIVE" && !a.obligations.length), glyph: "check" },
    { label: "Provision escrow", path: `/api/v1/settlement/escrow`, body: { agreementId: a.id }, show: a.status === "ACTIVE" && !a.escrow, glyph: "escrow" },
    { label: "Prepare funding", path: "/api/v1/settlement/fund", body: { agreementId: a.id }, show: a.status === "ACTIVE" && !!a.escrow, glyph: "liquidity" },
  ];
  return (
    <>
      {steps.filter((s) => s.show).map((s) => (
        <Button key={s.path} size="sm" glyph={s.glyph} loading={busy} onClick={() => onAct(s.path, s.body)}>{s.label}</Button>
      ))}
      {a.status === "ACTIVE" && a.escrow && (
        <ExecuteFundButton agreementId={a.id} onAct={onAct} busy={busy} />
      )}
      {(a.status === "FUNDED" || a.status === "SETTLING") && (
        <span className="text-[11.5px] text-[#97A18B]">Escrow funded — satisfy milestone evidence, verify, then authorize release.</span>
      )}
      {["COMPLETED", "CANCELLED", "EXPIRED"].includes(a.status) && (
        <span className="text-[11.5px] text-[#97A18B]">This agreement is closed. History remains inspectable above.</span>
      )}
    </>
  );
}

function ExecuteFundButton({ agreementId, onAct, busy }: { agreementId: string; onAct: (path: string, body?: unknown) => void; busy: boolean }) {
  const { data: instructions } = useQuery<{ instructions: { id: string; direction: string; status: string }[] }>({
    queryKey: ["instructions"],
    queryFn: () => api.get("/api/v1/instructions"),
    refetchInterval: 20000,
  });
  const pending = instructions?.instructions.find((i) => i.direction === "FUND" && ["CREATED", "FAILED"].includes(i.status));
  if (!pending) return null;
  return (
    <Button size="sm" variant="gold" glyph="escrow" loading={busy} onClick={() => onAct("/api/v1/settlement/execute-fund", { agreementId })}>
      Fund escrow on Stellar testnet
    </Button>
  );
}

function ObligationActions({
  selected, bundles, eligibility, onAct, busy,
}: {
  selected: AgreementDetail["agreement"]["obligations"][number];
  bundles: AgreementDetail["bundles"];
  eligibility?: { eligible: boolean; checks: { name: string; passed: boolean; detail: string }[] };
  onAct: (path: string, body?: unknown) => void;
  busy: boolean;
}) {
  const state = selected.status;
  const reviewable = bundles.filter((b) => ["SUBMITTED", "INCOMPLETE"].includes(b.status));
  return (
    <div className="flex flex-wrap gap-2">
      {["EVIDENCE_SUBMITTED", "IN_REVIEW"].includes(state) && reviewable.map((b) => (
        <React.Fragment key={b.id}>
          <Button size="sm" glyph="verification" loading={busy} onClick={() => onAct("/api/v1/evidence", { action: "review", bundleId: b.id, approve: true, reason: "Evidence complete and consistent — approved" })}>
            Verify bundle ({b.completeness}%)
          </Button>
          <Button size="sm" variant="danger" glyph="close" loading={busy} onClick={() => onAct("/api/v1/evidence", { action: "review", bundleId: b.id, approve: false, reason: "Evidence rejected by reviewer" })}>
            Reject
          </Button>
        </React.Fragment>
      ))}
      {state === "VERIFIED" && (
        <Button size="sm" variant="gold" glyph="authorization" loading={busy} onClick={() => onAct("/api/v1/settlement/authorize-release", { obligationId: selected.id })}>
          Authorize release
        </Button>
      )}
      {state === "AUTHORIZED" && (
        <span className="text-[11.5px] text-[#B49BD9] flex items-center gap-1.5"><Glyph name="authorization" size={13} /> Authorized — execute from the instruction below</span>
      )}
      {["DISPUTED", "ON_HOLD"].includes(state) && (
        <span className="text-[11.5px] text-[#DFA84E] flex items-center gap-1.5"><Glyph name="dispute" size={13} /> Dispute workflow in progress — funds held for this milestone only</span>
      )}
    </div>
  );
}

function EvidenceReqs({ reqs, bundles, onOpenSubmit }: { reqs: { key: string; kind: string; title: string; required: boolean }[]; bundles: AgreementDetail["bundles"]; onOpenSubmit: () => void }) {
  const provided = new Set(bundles.flatMap((b) => b.evidences.map((e) => e.requirementKey)));
  return (
    <div>
      <p className="field-label">Evidence requirements</p>
      <div className="flex flex-col gap-1.5">
        {reqs.map((r) => {
          const ok = provided.has(r.key);
          return (
            <div key={r.key} className="flex items-center gap-2 text-[12px]">
              <span className={ok ? "text-[#62C795]" : "text-[#DFA84E]"}><Glyph name={ok ? "check" : "evidence"} size={13} /></span>
              <span className="mono text-[10px] text-[#6E7A62]">{r.kind}</span>
              <span className="text-[#C8CCBB]">{r.title}</span>
              <span className="ml-auto text-[10.5px] text-[#6E7A62]">{ok ? "provided" : r.required ? "required" : "optional"}</span>
            </div>
          );
        })}
        {reqs.length === 0 && <p className="text-[11.5px] text-[#6E7A62]">No structured requirements — free-form evidence accepted.</p>}
        <Button size="sm" variant="ghost" glyph="evidence" className="mt-1 w-fit" onClick={onOpenSubmit}>Submit proof bundle</Button>
      </div>
    </div>
  );
}

function SubmitEvidenceDialog({ obligationId, requirements, onClose }: { obligationId: string | null; requirements: string; onClose: () => void }) {
  const qc = useQueryClient();
  const params = useParams<{ id: string }>();
  const reqs = JSON.parse(requirements || "[]") as { key: string; kind: string; title: string }[];
  const [items, setItems] = useState<Record<string, string>>({});
  const [docs, setDocs] = useState<Record<string, { filename: string; mime: string; base64: string }>>({});
  const attach = async (key: string, file: File | undefined) => {
    if (!file) return;
    if (file.size > 512 * 1024) {
      toast("err", "Document too large", "Attachments are capped at 512KB per evidence item.");
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    setDocs((d) => ({ ...d, [key]: { filename: file.name, mime: file.type || "application/octet-stream", base64: btoa(bin) } }));
  };
  const submit = useMutation({
    mutationFn: () =>
      api.post("/api/v1/evidence", {
        action: "submit_bundle",
        obligationId,
        bundleName: `Bundle ${new Date().toISOString().slice(0, 10)}`,
        items: reqs.map((r) => ({
          kind: r.kind,
          title: r.title,
          content: items[r.key] || `${r.title} — content recorded ${new Date().toISOString()}`,
          requirementKey: r.key,
          ...(docs[r.key] ? { document: docs[r.key] } : {}),
        })),
      }),
    onSuccess: (r) => {
      feedbackTone("verify");
      const res = r as { completeness: number; missingRequirements: string[] };
      toast("ok", `Proof bundle submitted (${res.completeness}% complete)`, res.missingRequirements.length ? `Still missing: ${res.missingRequirements.join(", ")}` : "Ready for authorized review.");
      qc.invalidateQueries({ queryKey: ["agreement", params.id] });
      onClose();
    },
    onError: (e) => toast("err", "Submission failed", (e as ApiError).message),
  });
  return (
    <Dialog open={!!obligationId} onOpenChange={onClose} title="Submit proof bundle" description="Each item is hashed (SHA-256) and signed with the issuer's Stellar key when available. Integrity ≠ truth: attestations carry accountability." wide>
      <div className="flex flex-col gap-3.5">
        {reqs.map((r) => (
          <Field key={r.key} label={`${r.kind} — ${r.title}`}>
            <Textarea rows={2} value={items[r.key] ?? ""} onChange={(e) => setItems((s) => ({ ...s, [r.key]: e.target.value }))} placeholder="Describe the fulfilment fact, serial numbers, inspection results…" />
            <div className="flex items-center gap-2 mt-1.5">
              <label className="text-[11px] text-[#97A18B] cursor-pointer hover:text-[#F5F2E8] transition-colors">
                <span className="inline-flex items-center gap-1.5"><Glyph name="evidence" size={12} /> Attach document (≤512KB)</span>
                <input type="file" className="hidden" onChange={(e) => void attach(r.key, e.target.files?.[0])} />
              </label>
              {docs[r.key] && (
                <span className="mono text-[10.5px] text-[#82AEDC] flex items-center gap-1.5">
                  {docs[r.key].filename}
                  <button type="button" onClick={() => setDocs((d) => { const next = { ...d }; delete next[r.key]; return next; })} className="text-[#E4656F]">remove</button>
                </span>
              )}
            </div>
          </Field>
        ))}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="evidence" loading={submit.isPending} onClick={() => submit.mutate()}>Hash, sign and submit</Button>
        </div>
      </div>
    </Dialog>
  );
}

function DisputeDialog({ open, onClose, obligations, obligationId }: { open: boolean; onClose: () => void; obligations: AgreementDetail["agreement"]["obligations"]; obligationId?: string }) {
  const qc = useQueryClient();
  const params = useParams<{ id: string }>();
  const [form, setForm] = useState({ obligationId: obligationId ?? "", reason: "QUALITY_DISCREPANCY", detail: "" });
  const submit = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/agreements/${params.id}/dispute`, {
        obligationId: form.obligationId,
        reason: form.reason,
        detail: form.detail,
      }),
    onSuccess: () => {
      toast("ok", "Dispute opened", "Only this milestone's funds are held. Other obligations continue unaffected.");
      qc.invalidateQueries({ queryKey: ["agreement", params.id] });
      onClose();
    },
    onError: (e) => toast("err", "Could not open dispute", (e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="Open dispute" description="Disputed milestone funds are held per the agreement's recovery policy. Unrelated milestones are never frozen.">
      <div className="flex flex-col gap-3.5">
        <Field label="Obligation">
          <Select value={form.obligationId} onChange={(e) => setForm({ ...form, obligationId: e.target.value })} options={[
            { value: "", label: "Select obligation…" },
            ...obligations.filter((o) => !["RELEASED", "CANCELLED"].includes(o.status)).map((o) => ({ value: o.id, label: `${o.key} — ${o.title}` })),
          ]} />
        </Field>
        <Field label="Reason">
          <Select value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} options={[
            { value: "NON_DELIVERY", label: "Non-delivery" }, { value: "QUALITY_DISCREPANCY", label: "Quality discrepancy" },
            { value: "EVIDENCE_CONFLICT", label: "Conflicting evidence" }, { value: "SPECIFICATION_MISMATCH", label: "Specification mismatch" },
            { value: "OTHER", label: "Other" },
          ]} />
        </Field>
        <Field label="Detail" hint="What discrepancy was observed? Reference the evidence.">
          <Textarea rows={3} value={form.detail} onChange={(e) => setForm({ ...form, detail: e.target.value })} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" glyph="dispute" loading={submit.isPending} disabled={!form.obligationId || form.detail.length < 10} onClick={() => submit.mutate()}>Open dispute</Button>
        </div>
      </div>
    </Dialog>
  );
}

function actionLabel(pathOrMessage: string): string {
  if (pathOrMessage.includes("submit")) return "Agreement submitted for acceptance";
  if (pathOrMessage.includes("accept")) return "Agreement accepted";
  if (pathOrMessage.includes("/escrow")) return "Escrow account provisioned";
  if (pathOrMessage.includes("/fund")) return "Funding instruction prepared";
  if (pathOrMessage.includes("execute-fund")) return "Escrow funded on Stellar testnet";
  if (pathOrMessage.includes("authorize-release")) return "Release authorized";
  if (pathOrMessage.includes("execute-release")) return "Milestone released on Stellar testnet";
  if (pathOrMessage.includes("review")) return "Evidence reviewed";
  if (pathOrMessage.includes("settlement.ineligible")) return "Milestone not eligible";
  return "Action completed";
}
