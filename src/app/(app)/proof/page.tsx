"use client";

// Proof Network — evidence bundles, integrity verification, challenges,
// corrections. Hash integrity ≠ real-world truth; the distinction is enforced
// in copy and in data.

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, StateChip, Skeleton, EmptyState, Progress, MonoId, Dialog, Textarea, Rise, ErrorNote } from "@/components/ui";
import { ProofConstellation } from "@/components/widgets";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";

interface Bundle {
  id: string; name: string; status: string; completeness: number; submittedAt?: string;
  obligation: { key: string; title: string; agreement: { reference: string; title: string } };
  evidences: { id: string; kind: string; title: string; status: string; contentHash: string; requirementKey: string; content: string; signature: string; issuerOrgId: string; submittedAt: string }[];
}
interface Integrity { hashValid: boolean; signatureValid: boolean | null; signerAddress: string | null }

export default function ProofPage() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const bundles = useQuery<{ bundles: Bundle[] }>({ queryKey: ["bundles"], queryFn: () => api.get("/api/v1/evidence") });
  const integrity = useQuery<Integrity>({
    queryKey: ["integrity", selected],
    queryFn: () => api.get(`/api/v1/evidence/integrity/${selected}`),
    enabled: !!selected,
  });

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
      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-3">
          {bundles.isLoading && <Skeleton h={160} />}
          {bundles.data?.bundles.length === 0 && (
            <EmptyState glyph="proof" title="No proof bundles yet" detail="Evidence is submitted against agreement obligations from the agreement workspace." />
          )}
          {bundles.data?.bundles.map((b, i) => (
            <Rise key={b.id} i={i}>
              <button
                onClick={() => setSelected(b.id === selected ? null : b.id)}
                className={`panel px-5 py-4 w-full text-left transition-colors ${selected === b.id ? "border-[rgba(69,228,255,0.45)]" : ""}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <span className="mono text-[10.5px] text-[#55648A]">{b.obligation.agreement.reference} · {b.obligation.key}</span>
                      <StateChip state={b.status} pulse={b.status === "SUBMITTED"} />
                    </div>
                    <p className="text-[14px] text-[#F2F6FF] mt-1 truncate">{b.name}</p>
                  </div>
                  <div className="w-40">
                    <p className="text-[10.5px] text-[#55648A] mb-1">Completeness {b.completeness}%</p>
                    <Progress value={b.completeness} accent={b.completeness === 100 ? "plasma" : "solar"} />
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {b.evidences.map((e) => (
                    <span key={e.id} className={`mono text-[10px] px-1.5 py-0.5 rounded border ${
                      e.status === "VERIFIED" ? "text-[#35C995] border-[rgba(53,201,149,0.35)]" :
                      e.status === "REJECTED" ? "text-[#FF647C] border-[rgba(255,100,124,0.35)]" :
                      "text-[#F2BC68] border-[rgba(242,188,104,0.35)]"}`}>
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
                        className="text-left rounded-[10px] border border-[rgba(124,141,176,0.14)] px-3.5 py-3 hover:border-[rgba(69,228,255,0.4)] transition-colors"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[12.5px] text-[#F2F6FF]">{e.title}</span>
                          <StateChip state={e.status} />
                        </div>
                        <p className="mt-1"><MonoId value={e.contentHash} display={12} /></p>
                        {e.signature && <p className="text-[10.5px] text-[#9B83FF] mt-0.5 flex items-center gap-1"><Glyph name="lock" size={11} /> signed by issuer key</p>}
                        {isSel && integrity.data && (
                          <p className="mt-1.5 text-[11px]">
                            integrity {integrity.data.hashValid ? <span className="text-[#35C995]">valid</span> : <span className="text-[#FF647C]">INVALID</span>}
                            {e.signature && <> · signature {integrity.data.signatureValid ? <span className="text-[#35C995]">valid</span> : <span className="text-[#FF647C]">INVALID</span>}</>}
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
            <p className="text-[12px] text-[#7C8DB0] leading-relaxed">
              A content hash proves the document you see is the document that was anchored — <span className="text-[#B8C4DE]">integrity, not truth</span>.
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
