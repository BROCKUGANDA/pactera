"use client";

// Organization & Governance — members, roles, approval inbox, audit trail with
// tamper-evident chain verification.

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, Field, Input, Select, StateChip, Skeleton, Dialog, Rise, OkNote, ErrorNote, MonoId } from "@/components/ui";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { feedbackTone } from "@/lib/stores";

interface OrgData {
  org: { id: string; name: string; kind: string; slug: string; country: string; publicKey: string; members: { id: string; role: string; status: string; title: string; user: { name: string; email: string; avatarHue: number } }[] };
  policies: { id: string; name: string; kind: string; rules: string }[];
  approvals: { id: string; kind: string; objectRef: string; summary: string; status: string; createdAt: string; requiredRole: string }[];
  auditChain: { intact: boolean; checked: number; brokenAtSeq?: number };
}
interface AuditRow { seq: number; actorType: string; action: string; resourceType: string; resourceId: string; after: string; createdAt: string; hash: string; prevHash: string }

export default function OrganizationPage() {
  const qc = useQueryClient();
  const [inviteOpen, setInviteOpen] = useState(false);
  const org = useQuery<OrgData>({ queryKey: ["org"], queryFn: () => api.get("/api/v1/organization") });
  const audit = useQuery<{ audit: AuditRow[] }>({ queryKey: ["audit"], queryFn: () => api.get("/api/v1/organization?view=audit") });

  const decide = useMutation({
    mutationFn: (v: { approvalId: string; decision: "APPROVED" | "REJECTED" }) => api.post("/api/v1/approvals", { ...v, note: "" }),
    onSuccess: (_, v) => {
      feedbackTone(v.decision === "APPROVED" ? "confirm" : "warn");
      toast("ok", `Approval ${v.decision.toLowerCase()}`, "The downstream settlement gate now accepts this instruction.");
      qc.invalidateQueries({ queryKey: ["org"] });
      qc.invalidateQueries({ queryKey: ["agreement"] });
    },
    onError: (e) => toast("err", "Decision failed", (e as ApiError).message),
  });

  const pending = org.data?.approvals ?? [];

  return (
    <div>
      <PageHeader
        glyph="organization"
        breadcrumb="Extend"
        title="Organization & Governance"
        subtitle="Members, roles, approval workflows and the tamper-evident audit chain"
      />

      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-4">
          <Panel
            title="Approval inbox"
            glyph="authorization"
            subtitle="Financial consequential actions require explicit human authorization here"
          >
            {pending.length === 0 && <p className="text-[12.5px] text-[#55648A]">No pending approvals.</p>}
            <div className="flex flex-col gap-2">
              {pending.map((ap) => (
                <div key={ap.id} className="rounded-[10px] border border-[rgba(242,188,104,0.3)] bg-[rgba(242,188,104,0.05)] px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="chip chip-progress">{ap.kind}</span>
                      <p className="text-[12.5px] text-[#F2F6FF] mt-1.5">{ap.summary}</p>
                      <p className="text-[10.5px] text-[#55648A] mt-0.5">{ap.createdAt.slice(0, 16).replace("T", " ")} · requires {ap.requiredRole}</p>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="ghost" glyph="close" loading={decide.isPending} onClick={() => decide.mutate({ approvalId: ap.id, decision: "REJECTED" })}>Reject</Button>
                      <Button size="sm" glyph="check" loading={decide.isPending} onClick={() => decide.mutate({ approvalId: ap.id, decision: "APPROVED" })}>Approve</Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="Audit trail" glyph="audit" subtitle="Hash-chained records: each entry commits to the previous — tampering is detectable">
            <div className={`rounded-[10px] border px-4 py-2.5 mb-3 flex items-center gap-2 text-[12.5px] ${org.data?.auditChain.intact ? "border-[rgba(53,201,149,0.3)] text-[#35C995]" : "border-[rgba(255,100,124,0.4)] text-[#FF647C]"}`}>
              <Glyph name={org.data?.auditChain.intact ? "check" : "warning"} size={14} />
              Chain {org.data?.auditChain.intact ? "verified intact" : `BROKEN at seq ${org.data?.auditChain.brokenAtSeq}`} · {org.data?.auditChain.checked ?? 0} entries
            </div>
            <div className="max-h-[380px] overflow-y-auto flex flex-col gap-1.5">
              {audit.data?.audit.map((r) => (
                <div key={r.seq} className="flex items-start gap-3 text-[11.5px] px-3 py-2 rounded-[8px] hover:bg-[rgba(23,35,59,0.5)]">
                  <span className="mono text-[#55648A] w-8 shrink-0">#{r.seq}</span>
                  <div className="min-w-0 flex-1">
                    <p className="mono text-[#B8C4DE] truncate">{r.action} <span className="text-[#55648A]">· {r.resourceType}</span></p>
                    <p className="text-[#55648A]">{r.createdAt.slice(0, 19).replace("T", " ")} · {r.actorType}</p>
                  </div>
                  <MonoId value={r.hash} display={6} />
                </div>
              ))}
            </div>
          </Panel>
        </div>

        <div className="flex flex-col gap-4">
          <Panel title="Workspace" glyph="organization" subtitle={org.data?.org.slug}>
            <div className="flex flex-col gap-2 text-[12.5px]">
              <div className="flex justify-between"><span className="text-[#7C8DB0]">Name</span><span className="text-[#F2F6FF]">{org.data?.org.name}</span></div>
              <div className="flex justify-between"><span className="text-[#7C8DB0]">Kind</span><span className="chip chip-neutral">{org.data?.org.kind}</span></div>
              <div className="flex justify-between"><span className="text-[#7C8DB0]">Country</span><span className="text-[#F2F6FF]">{org.data?.org.country || "—"}</span></div>
              <div className="flex justify-between items-center"><span className="text-[#7C8DB0]">Treasury</span><MonoId value={org.data?.org.publicKey ?? ""} display={8} /></div>
            </div>
          </Panel>
          <Panel title="Members" glyph="organization" actions={<Button size="sm" variant="ghost" glyph="plus" onClick={() => setInviteOpen(true)}>Invite</Button>}>
            <div className="flex flex-col gap-2">
              {org.data?.org.members.map((m) => (
                <div key={m.id} className="flex items-center gap-3">
                  <span
                    className="w-8 h-8 rounded-full flex items-center justify-center text-[12px] font-bold text-[#08131C]"
                    style={{ background: `hsl(${m.user.avatarHue} 70% 60%)` }}
                  >
                    {m.user.name.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] text-[#F2F6FF] truncate">{m.user.name}</p>
                    <p className="text-[10.5px] text-[#55648A] truncate">{m.user.email}</p>
                  </div>
                  <span className="chip chip-neutral">{m.role}</span>
                </div>
              ))}
            </div>
          </Panel>
          <Panel title="Policies" glyph="shield">
            <div className="flex flex-col gap-2 text-[12px]">
              {org.data?.policies.map((p) => (
                <div key={p.id} className="px-3 py-2 rounded-[10px] border border-[rgba(124,141,176,0.12)]">
                  <p className="text-[#F2F6FF]">{p.name}</p>
                  <p className="mono text-[10.5px] text-[#55648A]">{p.kind}</p>
                </div>
              ))}
              {org.data?.policies.length === 0 && <p className="text-[#55648A]">No explicit policies configured — platform defaults apply.</p>}
            </div>
          </Panel>
        </div>
      </div>

      <InviteDialog open={inviteOpen} onClose={() => setInviteOpen(false)} />
    </div>
  );
}

function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ email: "", role: "BUYER", title: "" });
  const [error, setError] = useState<string | null>(null);
  const invite = useMutation({
    mutationFn: () => api.post("/api/v1/organization", { action: "invite", ...form }),
    onSuccess: () => {
      toast("ok", "Member added", "They can sign in with this email immediately (demo provisioning).");
      qc.invalidateQueries({ queryKey: ["org"] });
      onClose();
    },
    onError: (e) => setError((e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="Invite member" description="Assign a role — permissions come from the RBAC matrix, never from client claims.">
      <div className="flex flex-col gap-3.5">
        <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="colleague@company.com" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Role">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} options={["ADMIN", "BUYER", "SUPPLIER", "VERIFIER", "DEVELOPER"].map((r) => ({ value: r, label: r }))} />
          </Field>
          <Field label="Title"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Procurement lead" /></Field>
        </div>
        {error && <ErrorNote message="Invite failed" detail={error} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="plus" loading={invite.isPending} disabled={!form.email} onClick={() => invite.mutate()}>Invite</Button>
        </div>
      </div>
    </Dialog>
  );
}
