"use client";

// Dispute Resolution Room — scoped holds, independent review, recorded
// resolution. Resolution alone never moves funds: RELEASE/REFUND outcomes
// create a pending approval in the buying org's inbox (settlement gate).

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { toast } from "@/components/shell";
import { PageHeader, Panel, Button, StateChip, Skeleton, EmptyState, Field, Input, Textarea, Select, Dialog, ErrorNote, Rise } from "@/components/ui";

interface DisputeRow {
  id: string; agreementId: string; obligationId: string; openedByOrgId: string;
  reason: string; detail: string; status: string; resolution: string;
  reviewerId: string; openedAt: string;
  agreement: { reference: string; title: string };
}

interface AgreementListRow {
  id: string; reference: string; title: string; status: string;
}

interface AgreementDetail {
  id: string;
  obligations: { id: string; key: string; title: string; status: string }[];
}

const OUTCOMES = [
  { value: "RELEASE", label: "Release to supplier" },
  { value: "REFUND", label: "Refund to buyer" },
  { value: "PARTIAL", label: "Partial settlement (approval required)" },
  { value: "WITHDRAWN", label: "Withdraw dispute" },
] as const;

export default function DisputesPage() {
  const qc = useQueryClient();
  const disputes = useQuery<{ disputes: DisputeRow[] }>({ queryKey: ["disputes"], queryFn: () => api.get("/api/v1/disputes/list") });
  const agreements = useQuery<{ agreements: AgreementListRow[] }>({ queryKey: ["agreements"], queryFn: () => api.get("/api/v1/agreements") });
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [resolveFor, setResolveFor] = useState<DisputeRow | null>(null);
  const [assignFor, setAssignFor] = useState<DisputeRow | null>(null);
  const [selectedAgreementId, setSelectedAgreementId] = useState("");
  const agreementDetail = useQuery<AgreementDetail>({
    queryKey: ["agreement", selectedAgreementId],
    queryFn: () => api.get(`/api/v1/agreements/${selectedAgreementId}`),
    enabled: !!selectedAgreementId,
  });
  const [openForm, setOpenForm] = useState({ obligationId: "", reason: "NON_DELIVERY", detail: "" });
  const [assignForm, setAssignForm] = useState({ reviewerMembershipId: "" });
  const [resolveForm, setResolveForm] = useState<{ outcome: (typeof OUTCOMES)[number]["value"]; note: string }>({ outcome: "RELEASE", note: "" });

  const invalidate = () => qc.invalidateQueries({ queryKey: ["disputes"] });

  const openDispute = useMutation({
    mutationFn: () => api.post("/api/v1/disputes/open", openForm),
    onSuccess: () => { toast("ok", "Dispute opened", "Only this obligation is held — other milestones continue."); setOpenFor(null); invalidate(); },
    onError: (e) => toast("err", "Open failed", (e as Error).message),
  });

  const assignReviewer = useMutation({
    mutationFn: () => api.post("/api/v1/disputes/assign", { disputeId: assignFor?.id, reviewerMembershipId: assignForm.reviewerMembershipId }),
    onSuccess: () => { toast("ok", "Reviewer assigned", "Dispute is now UNDER_REVIEW with the designated verifier."); setAssignFor(null); invalidate(); },
    onError: (e) => toast("err", "Assign failed", (e as Error).message),
  });

  const resolveDispute = useMutation({
    mutationFn: () => api.post("/api/v1/disputes/resolve", { disputeId: resolveFor?.id, outcome: resolveForm.outcome, note: resolveForm.note }),
    onSuccess: (r) => {
      const status = (r as { status: string }).status;
      toast("ok", `Dispute resolved: ${status.replace(/_/g, " ")}`, "Any payment still requires the buying org's approval in the inbox.");
      setResolveFor(null);
      invalidate();
      qc.invalidateQueries({ queryKey: ["org"] });
    },
    onError: (e) => toast("err", "Resolve failed", (e as Error).message),
  });

  const rows = disputes.data?.disputes ?? [];

  return (
    <div>
      <PageHeader
        glyph="dispute"
        breadcrumb="Operate"
        title="Dispute Resolution Room"
        subtitle="Scoped holds per obligation, independent review, and recorded outcomes — resolution never moves money by itself"
        actions={<Button glyph="plus" onClick={() => setOpenFor("new")}>Open dispute</Button>}
      />

      {disputes.error && <ErrorNote message="Disputes failed to load" detail={disputes.error.message} />}
      {disputes.isLoading && <Skeleton h={220} />}
      {!disputes.isLoading && rows.length === 0 && (
        <EmptyState glyph="dispute" title="No disputes in this workspace" detail="Disputes you participate in (as buyer, supplier, or designated verifier) appear here." />
      )}

      <div className="flex flex-col gap-3">
        {rows.map((d, i) => (
          <Rise key={d.id} i={i}>
            <Panel
              title={`${d.agreement.reference} — ${d.reason.replace(/_/g, " ")}`}
              subtitle={`${d.agreement.title} · opened ${new Date(d.openedAt).toLocaleString()}`}
              glyph="dispute"
              actions={<StateChip state={d.status} />}
            >
              <p className="text-[13px] text-[#C8CCBB] whitespace-pre-wrap mb-3">{d.detail}</p>
              {d.resolution && <p className="text-[12.5px] text-[#97A18B] mb-3">Resolution note: {d.resolution}</p>}
              <div className="flex flex-wrap gap-2">
                {d.status === "OPEN" && (
                  <Button size="sm" variant="ghost" glyph="authorization" onClick={() => { setAssignFor(d); setAssignForm({ reviewerMembershipId: "" }); }}>
                    Assign reviewer
                  </Button>
                )}
                {d.status === "UNDER_REVIEW" && (
                  <Button size="sm" variant="gold" glyph="verification" onClick={() => { setResolveFor(d); setResolveForm({ outcome: "RELEASE", note: "" }); }}>
                    Resolve dispute
                  </Button>
                )}
                <Button size="sm" variant="ghost" glyph="agreement" onClick={() => window.open(`/agreements/${d.agreementId}`, "_self")}>
                  Open agreement
                </Button>
              </div>
            </Panel>
          </Rise>
        ))}
      </div>

      <Dialog open={openFor !== null} onOpenChange={(o) => !o && setOpenFor(null)} title="Open a dispute" description="Holds only the disputed obligation. Other milestones and agreements are unaffected.">
        <div className="flex flex-col gap-4">
          <Field label="Agreement">
            <Select
              value={selectedAgreementId}
              onChange={(e) => { setSelectedAgreementId(e.target.value); setOpenForm((f) => ({ ...f, obligationId: "" })); }}
              options={[{ value: "", label: "Select agreement…" }, ...(agreements.data?.agreements ?? []).map((a) => ({ value: a.id, label: `${a.reference} — ${a.title}` }))]}
            />
          </Field>
          <Field label="Obligation">
            <Select
              value={openForm.obligationId}
              onChange={(e) => setOpenForm((f) => ({ ...f, obligationId: e.target.value }))}
              options={[{ value: "", label: "Select obligation…" }, ...(agreementDetail.data?.obligations ?? [])
                .filter((o) => !["RELEASED", "CANCELLED"].includes(o.status))
                .map((o) => ({ value: o.id, label: `${o.key} — ${o.title} (${o.status})` }))]}
            />
          </Field>
          <Field label="Reason">
            <Select
              value={openForm.reason}
              onChange={(e) => setOpenForm((f) => ({ ...f, reason: e.target.value }))}
              options={[
                { value: "NON_DELIVERY", label: "Non-delivery" },
                { value: "QUALITY_DISCREPANCY", label: "Quality discrepancy" },
                { value: "EVIDENCE_CONFLICT", label: "Evidence conflict" },
                { value: "SPECIFICATION_MISMATCH", label: "Specification mismatch" },
                { value: "OTHER", label: "Other" },
              ]}
            />
          </Field>
          <Field label="Detail" hint="Describe the discrepancy with facts, serials, or document references.">
            <Textarea value={openForm.detail} onChange={(e) => setOpenForm((f) => ({ ...f, detail: e.target.value }))} rows={4} placeholder="What was agreed, what arrived (or did not), and where evidence conflicts…" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpenFor(null)}>Cancel</Button>
            <Button glyph="dispute" loading={openDispute.isPending} disabled={!openForm.obligationId || openForm.detail.trim().length < 10} onClick={() => openDispute.mutate()}>
              Open dispute
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog open={assignFor !== null} onOpenChange={(o) => !o && setAssignFor(null)} title="Assign independent reviewer" description="The reviewer must belong to the agreement's designated verifier organization.">
        <div className="flex flex-col gap-4">
          <Field label="Reviewer membership ID" hint="Membership ID of a verifier-org member who is not part of the disputing organization.">
            <Input value={assignForm.reviewerMembershipId} onChange={(e) => setAssignForm({ reviewerMembershipId: e.target.value })} placeholder="membership id…" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setAssignFor(null)}>Cancel</Button>
            <Button glyph="authorization" loading={assignReviewer.isPending} disabled={!assignForm.reviewerMembershipId.trim()} onClick={() => assignReviewer.mutate()}>
              Assign reviewer
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog open={resolveFor !== null} onOpenChange={(o) => !o && setResolveFor(null)} title="Resolve dispute" description="RELEASE / REFUND / PARTIAL create a pending approval in the buying org's inbox — funds move only after that approval and settlement execution.">
        <div className="flex flex-col gap-4">
          <Field label="Outcome">
            <Select value={resolveForm.outcome} onChange={(e) => setResolveForm((f) => ({ ...f, outcome: e.target.value as typeof f.outcome }))} options={OUTCOMES.map((o) => ({ value: o.value, label: o.label }))} />
          </Field>
          <Field label="Resolution note" hint="Recorded permanently with the dispute and shown to both parties.">
            <Textarea value={resolveForm.note} onChange={(e) => setResolveForm((f) => ({ ...f, note: e.target.value }))} rows={3} placeholder="Basis for the outcome, evidence relied upon, remedy agreed…" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setResolveFor(null)}>Cancel</Button>
            <Button glyph="verification" loading={resolveDispute.isPending} disabled={resolveForm.note.trim().length < 3} onClick={() => resolveDispute.mutate()}>
              Record resolution
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
