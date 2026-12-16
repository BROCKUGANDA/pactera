"use client";

// Proof Network — evidence bundles, integrity verification, challenges,
// corrections. Hash integrity ≠ real-world truth; the distinction is enforced
// in copy and in data.

import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, StateChip, Skeleton, EmptyState, Progress, MonoId, Dialog, Textarea, Rise, ErrorNote, Stat } from "@/components/ui";
import { ProofConstellation } from "@/components/widgets";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { CopyButton } from "@/components/bits";

interface Bundle {
  id: string; name: string; status: string; completeness: number; submittedAt?: string;
  obligation: { key: string; title: string; agreement: { reference: string; title: string } };
  evidences: { id: string; kind: string; title: string; status: string; contentHash: string; requirementKey: string; content: string; signature: string; issuerOrgId: string; submittedAt: string }[];
}
interface Integrity { hashValid: boolean; signatureValid: boolean | null; signerAddress: string | null }

export default function ProofPage() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [kindFilter, setKindFilter] = useState<string>("ALL");
  const bundles = useQuery<{ bundles: Bundle[] }>({ queryKey: ["bundles"], queryFn: () => api.get("/api/v1/evidence") });
  const integrity = useQuery<Integrity>({
    queryKey: ["integrity", selected],
    queryFn: () => api.get(`/api/v1/evidence/integrity/${selected}`),
    enabled: !!selected,
  });

  const filtered = useMemo(() => {
    const all = bundles.data?.bundles ?? [];
    return all.filter((b) => {
      const statusOk = statusFilter === "ALL" ||
        (statusFilter === "PENDING_REVIEW" ? ["SUBMITTED", "CHALLENGED"].includes(b.status) : b.status === statusFilter);
      const kindOk = kindFilter === "ALL" || b.evidences.some((e) => e.kind === kindFilter);
      return statusOk && kindOk;
    });
  }, [bundles.data, statusFilter, kindFilter]);

  const stats = useMemo(() => {
    const all = bundles.data?.bundles ?? [];
    const evidences = all.flatMap((b) => b.evidences);
    return {
      bundles: all.length,
      pending: all.filter((b) => ["SUBMITTED", "CHALLENGED"].includes(b.status)).length,
      verified: evidences.filter((e) => e.status === "VERIFIED").length,
      signed: evidences.filter((e) => e.signature).length,
    };
  }, [bundles.data]);

  const review = useMutation({
    mutationFn: (v: { bundleId: string; approve: boolean }) =>
      api.post("/api/v1/evidence", { action: "review", ...v, reason: v.approve ? "Verified by authorized reviewer" : "Rejected by reviewer" }),
    onSuccess: (_, v) => {
      toast("ok", v.approve ? "Bundle verified" : "Bundle rejected", v.approve ? "Milestone is now settlement-eligible pending authorization." : "Supplier may correct and resubmit.");
      qc.invalidateQueries({ queryKey: ["bundles"] });
    },
    onError: (e) => toast("err", "Review failed", (e as ApiError).message),
  });

  const challenge = useMutation({
    mutationFn: (v: { bundleId: string; reason: string }) => api.post("/api/v1/evidence", { action: "challenge", ...v }),
    onSuccess: () => {
      toast("ok", "Challenge opened", "The bundle returns to review until the challenge resolves.");
      qc.invalidateQueries({ queryKey: ["bundles"] });
    },
    onError: (e) => toast("err", "Challenge failed", (e as ApiError).message),
  });

  const selectedBundle = bundles.data?.bundles.find((b) => b.id === selected);

  return (
    <div>
      <PageHeader
        glyph="proof"
        breadcrumb="Proof Network"
        title="Evidence & Verification"
        subtitle="Signed attestations, document integrity hashes, verifier review, challenges and provenance"
      />

      {/* Proof network stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Stat label="Bundles" value={String(stats.bundles)} glyph="proof" detail="Across all agreements" />
        <Stat label="Awaiting review" value={String(stats.pending)} glyph="verification" accent="solar" detail="Verifier action required" />
        <Stat label="Verified evidence" value={String(stats.verified)} glyph="check" accent="plasma" detail="Integrity + review passed" />
        <Stat label="Signed records" value={String(stats.signed)} glyph="lock" accent="nebula" detail="Issuer key signatures" />
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-1.5 mb-5">
        {["ALL", "PENDING_REVIEW", "COMPLETE", "INCOMPLETE", "CHALLENGED"].map((s) => (
          <button key={s} onClick={() => setStatusFilter(s)} className={`chip ${statusFilter === s ? "chip-ready" : "chip-muted"}`}>
            {s.replace(/_/g, " ").toLowerCase()}
          </button>
        ))}
        <span className="w-px bg-[rgba(151,161,139,0.2)] mx-1" />
        {["ALL", "ATTESTATION", "DOCUMENT", "INSPECTION", "SERIALS", "DECLARATION", "ACCEPTANCE"].map((s) => (
          <button key={s} onClick={() => setKindFilter(s)} className={`chip ${kindFilter === s ? "chip-verified" : "chip-muted"}`}>
            {s.toLowerCase()}
          </button>
        ))}
      </div>
      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-3">
          {bundles.error && <ErrorNote message="Proof bundles failed to load" detail={bundles.error.message} />}
          {bundles.isLoading && <Skeleton h={160} />}
          {bundles.data?.bundles.length === 0 && (
            <EmptyState glyph="proof" title="No proof bundles yet" detail="Evidence is submitted against agreement obligations from the agreement workspace." />
          )}
          {!bundles.isLoading && filtered.length === 0 && bundles.data && bundles.data.bundles.length > 0 && (
            <EmptyState glyph="search" title="No bundles match the filters" detail="Clear a filter to see more of the proof network." />
          )}
          {filtered.map((b, i) => (
            <Rise key={b.id} i={i}>
              <button
                onClick={() => setSelected(b.id === selected ? null : b.id)}
                className={`panel px-5 py-4 w-full text-left transition-colors ${selected === b.id ? "border-[rgba(232,138,92,0.45)]" : ""}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <span className="mono text-[10.5px] text-[#6E7A62]">{b.obligation.agreement.reference} · {b.obligation.key}</span>
                      <StateChip state={b.status} pulse={b.status === "SUBMITTED"} />
                    </div>
                    <p className="text-[14px] text-[#F5F2E8] mt-1 truncate">{b.name}</p>
                  </div>
                  <div className="w-40">
                    <p className="text-[10.5px] text-[#6E7A62] mb-1">Completeness {b.completeness}%</p>
                    <Progress value={b.completeness} accent={b.completeness === 100 ? "plasma" : "solar"} />
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {b.evidences.map((e) => (
                    <span key={e.id} className={`mono text-[10px] px-1.5 py-0.5 rounded border ${
                      e.status === "VERIFIED" ? "text-[#62C795] border-[rgba(98,199,149,0.35)]" :
                      e.status === "REJECTED" ? "text-[#E4656F] border-[rgba(228,101,111,0.35)]" :
                      "text-[#DCB264] border-[rgba(220,178,100,0.35)]"}`}>
                      {e.kind}
                    </span>
                  ))}
                </div>
              </button>
            </Rise>
          ))}
        </div>

        <div className="flex flex-col gap-4">
          {selectedBundle && (
            <>
              <Panel title={selectedBundle.name} glyph="proof" subtitle={`${selectedBundle.obligation.key} · ${selectedBundle.obligation.agreement.reference}`}>
                <ProofConstellation
                  items={selectedBundle.evidences.map((e) => ({
                    id: e.id, kind: e.kind, title: e.title, status: e.status, contentHash: e.contentHash, issuerOrgId: e.issuerOrgId, requirementKey: e.requirementKey,
                  }))}
                  onSelect={setSelected as (id: string) => void}
                />
                <div className="flex flex-wrap gap-2 mt-2">
                  <Button size="sm" glyph="verification" loading={review.isPending} onClick={() => review.mutate({ bundleId: selectedBundle.id, approve: true })}>Verify bundle</Button>
                  <Button size="sm" variant="danger" glyph="close" loading={review.isPending} onClick={() => review.mutate({ bundleId: selectedBundle.id, approve: false })}>Reject</Button>
                  <ChallengeButton onSubmit={(reason) => challenge.mutate({ bundleId: selectedBundle.id, reason })} loading={challenge.isPending} />
                </div>
              </Panel>
              <Panel title="Evidence records" glyph="evidence" subtitle="SHA-256 integrity anchors + issuer signatures">
                <div className="flex flex-col gap-3">
                  {selectedBundle.evidences.map((e) => {
                    const isSel = integrity.data && selected === e.id;
                    return (
                      <button
                        key={e.id}
                        onClick={() => { setSelected(e.id); }}
                        className="text-left rounded-[10px] border border-[rgba(151,161,139,0.14)] px-3.5 py-3 hover:border-[rgba(232,138,92,0.4)] transition-colors"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[12.5px] text-[#F5F2E8]">{e.title}</span>
                          <StateChip state={e.status} />
                        </div>
                        <p className="mt-1 flex items-center gap-2">
                          <MonoId value={e.contentHash} display={12} />
                          <CopyButton value={e.contentHash} label="copy hash" />
                        </p>
                        {e.signature && <p className="text-[10.5px] text-[#B49BD9] mt-0.5 flex items-center gap-1"><Glyph name="lock" size={11} /> signed by issuer key</p>}
                        {isSel && integrity.data && (
                          <p className="mt-1.5 text-[11px]">
                            integrity {integrity.data.hashValid ? <span className="text-[#62C795]">valid</span> : <span className="text-[#E4656F]">INVALID</span>}
                            {e.signature && <> · signature {integrity.data.signatureValid ? <span className="text-[#62C795]">valid</span> : <span className="text-[#E4656F]">INVALID</span>}</>}
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>
              </Panel>
            </>
          )}
          <Panel title="What evidence proves" glyph="shield">
            <p className="text-[12px] text-[#97A18B] leading-relaxed">
              A content hash proves the document you see is the document that was anchored — <span className="text-[#C8CCBB]">integrity, not truth</span>.
              Physical claims require accountable attestations from identified issuers and authorized review. PACTERRA never conflates the two.
            </p>
          </Panel>
        </div>
      </div>
    </div>
  );
}

function ChallengeButton({ onSubmit, loading }: { onSubmit: (reason: string) => void; loading: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <>
      <Button size="sm" variant="ghost" glyph="dispute" onClick={() => setOpen(true)}>Challenge</Button>
      <Dialog open={open} onOpenChange={setOpen} title="Challenge evidence" description="Record why this bundle conflicts with the agreement or other evidence.">
        <div className="flex flex-col gap-3.5">
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Serial numbers on the delivery attestation do not match the packing list…" />
          {reason.length < 8 && <ErrorNote message="A substantive reason (8+ characters) is required." />}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="danger" glyph="dispute" loading={loading} disabled={reason.length < 8} onClick={() => { onSubmit(reason); setOpen(false); }}>Open challenge</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
