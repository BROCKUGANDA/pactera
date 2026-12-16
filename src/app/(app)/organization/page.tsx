"use client";

// Organization & Governance — members, roles, approval inbox, audit trail with
// tamper-evident chain verification.

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, Field, Input, Select, StateChip, Skeleton, Dialog, Rise, OkNote, ErrorNote, MonoId } from "@/components/ui";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { timeAgo } from "@/components/bits";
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [auditFilter, setAuditFilter] = useState("");
  const org = useQuery<OrgData>({ queryKey: ["org"], queryFn: () => api.get("/api/v1/organization") });
  const audit = useQuery<{ audit: AuditRow[] }>({
    queryKey: ["audit", auditFilter],
    queryFn: () => api.get(`/api/v1/organization?view=audit${auditFilter ? `&action=${encodeURIComponent(auditFilter)}` : ""}`),
  });
  const sessions = useQuery<{ sessions: { id: string; createdAt: string; expiresAt: string; activeOrgId: string }[]; currentSessionId: string | null }>({
    queryKey: ["sessions"], queryFn: () => api.get("/api/v1/organization?view=sessions"),
  });

  const revokeSessions = useMutation({
    mutationFn: () => api.post("/api/v1/organization", { action: "revoke_sessions", keepCurrent: true }),
    onSuccess: (r) => {
      toast("ok", `${(r as { revoked: number }).revoked} session(s) revoked`, "Other devices were signed out. This device stays signed in.");
      qc.invalidateQueries({ queryKey: ["sessions"] });
    },
    onError: (e) => toast("err", "Revocation failed", (e as ApiError).message),
  });

  const verifyChain = useMutation({
    mutationFn: () => api.post("/api/v1/organization", { action: "verify_audit_chain" }),
    onSuccess: (r) => {
      const res = r as { intact: boolean; checked: number };
      toast(res.intact ? "ok" : "err", res.intact ? "Chain verified intact" : "CHAIN BROKEN", `${res.checked} hash-chained records checked.`);
      qc.invalidateQueries({ queryKey: ["org"] });
    },
    onError: (e) => toast("err", "Verification failed", (e as ApiError).message),
  });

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

  const registerPasskey = async () => {
    try {
      const { startRegistration } = await import("@simplewebauthn/browser");
      const begun = await api.post<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string }>(
        "/api/v1/auth/passkey-register-options",
        {}
      );
      const attestation = await startRegistration({ optionsJSON: begun.options });
      await api.post("/api/v1/auth/passkey-register-verify", { challengeId: begun.challengeId, response: attestation });
      toast("ok", "Passkey registered", "You can now sign in with this device's passkey.");
    } catch (e) {
      toast("err", "Passkey registration failed", e instanceof Error ? e.message : "Unknown error");
    }
  };

  const pending = org.data?.approvals ?? [];

  return (
    <div>
      <PageHeader
        glyph="organization"
        breadcrumb="Extend"
        title="Organization & Governance"
        subtitle="Members, roles, approval workflows and the tamper-evident audit chain"
        actions={
          <>
            <a href="/api/v1/export/audit" download className="inline-flex">
              <Button variant="ghost" size="sm" glyph="evidence">Export audit</Button>
            </a>
            <Button variant="ghost" size="sm" glyph="lock" onClick={registerPasskey}>Register passkey</Button>
            <Button variant="ghost" size="sm" glyph="organization" onClick={() => setSettingsOpen(true)}>Settings</Button>
          </>
        }
      />

      {org.error && <ErrorNote message="Organization failed to load" detail={org.error.message} />}

      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-4">
          <Panel
            title="Approval inbox"
            glyph="authorization"
            subtitle="Financial consequential actions require explicit human authorization here"
          >
            {pending.length === 0 && <p className="text-[12.5px] text-[#6E7A62]">No pending approvals.</p>}
            <div className="flex flex-col gap-2">
              {pending.map((ap) => (
                <div key={ap.id} className="rounded-[10px] border border-[rgba(220,178,100,0.3)] bg-[rgba(220,178,100,0.05)] px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="chip chip-progress">{ap.kind}</span>
                      <p className="text-[12.5px] text-[#F5F2E8] mt-1.5">{ap.summary}</p>
                      <p className="text-[10.5px] text-[#6E7A62] mt-0.5">{ap.createdAt.slice(0, 16).replace("T", " ")} · requires {ap.requiredRole}</p>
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

          <Panel
            title="Audit trail"
            glyph="audit"
            subtitle="Hash-chained records: each entry commits to the previous — tampering is detectable"
            actions={
              <>
                <Input
                  value={auditFilter}
                  onChange={(e) => setAuditFilter(e.target.value)}
                  placeholder="filter by action…"
                  className="!py-1.5 !text-[12px] w-44"
                />
                <Button size="sm" variant="ghost" glyph="verification" loading={verifyChain.isPending} onClick={() => verifyChain.mutate()}>Verify chain</Button>
              </>
            }
          >
            <div className={`rounded-[10px] border px-4 py-2.5 mb-3 flex items-center gap-2 text-[12.5px] ${org.data?.auditChain.intact ? "border-[rgba(98,199,149,0.3)] text-[#62C795]" : "border-[rgba(228,101,111,0.4)] text-[#E4656F]"}`}>
              <Glyph name={org.data?.auditChain.intact ? "check" : "warning"} size={14} />
              Chain {org.data?.auditChain.intact ? "verified intact" : `BROKEN at seq ${org.data?.auditChain.brokenAtSeq}`} · {org.data?.auditChain.checked ?? 0} entries
            </div>
            <div className="max-h-[380px] overflow-y-auto flex flex-col gap-1.5">
              {audit.data?.audit.map((r) => (
                <div key={r.seq} className="flex items-start gap-3 text-[11.5px] px-3 py-2 rounded-[8px] hover:bg-[rgba(26,34,20,0.5)]">
                  <span className="mono text-[#6E7A62] w-8 shrink-0">#{r.seq}</span>
                  <div className="min-w-0 flex-1">
                    <p className="mono text-[#C8CCBB] truncate">{r.action} <span className="text-[#6E7A62]">· {r.resourceType}</span></p>
                    <p className="text-[#6E7A62]">{timeAgo(r.createdAt)} · {r.actorType}</p>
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
              <div className="flex justify-between"><span className="text-[#97A18B]">Name</span><span className="text-[#F5F2E8]">{org.data?.org.name}</span></div>
              <div className="flex justify-between"><span className="text-[#97A18B]">Kind</span><span className="chip chip-neutral">{org.data?.org.kind}</span></div>
              <div className="flex justify-between"><span className="text-[#97A18B]">Country</span><span className="text-[#F5F2E8]">{org.data?.org.country || "—"}</span></div>
              <div className="flex justify-between items-center"><span className="text-[#97A18B]">Treasury</span><MonoId value={org.data?.org.publicKey ?? ""} display={8} /></div>
            </div>
          </Panel>
          <Panel title="Members" glyph="organization" actions={<Button size="sm" variant="ghost" glyph="plus" onClick={() => setInviteOpen(true)}>Invite</Button>}>
            <div className="flex flex-col gap-2">
              {org.data?.org.members.map((m) => (
                <div key={m.id} className="flex items-center gap-3">
                  <span
                    className="w-8 h-8 rounded-full flex items-center justify-center text-[12px] font-bold text-[#141007]"
                    style={{ background: `hsl(${m.user.avatarHue} 70% 60%)` }}
                  >
                    {m.user.name.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] text-[#F5F2E8] truncate">{m.user.name}</p>
                    <p className="text-[10.5px] text-[#6E7A62] truncate">{m.user.email}</p>
                  </div>
                  <span className="chip chip-neutral">{m.role}</span>
                </div>
              ))}
            </div>
          </Panel>
          <Panel
            title="Policies"
            glyph="shield"
            actions={<Button size="sm" variant="ghost" glyph="lock" onClick={() => revokeSessions.mutate()}>Sign out other devices</Button>}
          >
            <div className="flex flex-col gap-2 text-[12px]">
              {org.data?.policies.map((p) => (
                <div key={p.id} className="px-3 py-2 rounded-[10px] border border-[rgba(151,161,139,0.12)]">
                  <p className="text-[#F5F2E8]">{p.name}</p>
                  <p className="mono text-[10.5px] text-[#6E7A62]">{p.kind}</p>
                </div>
              ))}
              {org.data?.policies.length === 0 && <p className="text-[#6E7A62]">No explicit policies configured — platform defaults apply.</p>}
            </div>
          </Panel>
          <Panel title="Active sessions" glyph="lock" subtitle="Your signed-in devices">
            <div className="flex flex-col gap-2 text-[12px]">
              {sessions.data?.sessions.map((s) => (
                <div key={s.id} className="flex items-center justify-between rounded-[10px] border border-[rgba(151,161,139,0.12)] px-3 py-2">
                  <div>
                    <p className="text-[#C8CCBB]">{s.id === sessions.data?.currentSessionId ? "This device" : "Other session"}</p>
                    <p className="text-[10.5px] text-[#6E7A62]">started {timeAgo(s.createdAt)} · expires {s.expiresAt.slice(0, 10)}</p>
                  </div>
                  <span className={`chip ${s.id === sessions.data?.currentSessionId ? "chip-ready" : "chip-muted"}`}>active</span>
                </div>
              ))}
              {sessions.data?.sessions.length === 0 && <p className="text-[#6E7A62]">No active sessions.</p>}
            </div>
          </Panel>
        </div>
      </div>

      <InviteDialog open={inviteOpen} onClose={() => setInviteOpen(false)} />
      <OrgSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} org={org.data?.org} />
    </div>
  );
}

// ── Organization settings — audited name/country changes ───────────────────
function OrgSettingsDialog({ open, onClose, org }: { open: boolean; onClose: () => void; org?: OrgData["org"] }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<{ name: string; country: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const value = form ?? { name: org?.name ?? "", country: org?.country ?? "" };
  const save = useMutation({
    mutationFn: () => api.post("/api/v1/organization", { action: "update_org", name: value.name, country: value.country }),
    onSuccess: () => {
      toast("ok", "Organization updated", "The change is committed to the audit chain with before/after values.");
      qc.invalidateQueries({ queryKey: ["org"] });
      qc.invalidateQueries({ queryKey: ["me"] });
      onClose();
    },
    onError: (e) => setError((e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="Organization settings" description="Changes are audited with full before/after records.">
      <div className="flex flex-col gap-3.5">
        <Field label="Organization name"><Input value={value.name} onChange={(e) => setForm({ ...value, name: e.target.value })} /></Field>
        <Field label="Country"><Input value={value.country} onChange={(e) => setForm({ ...value, country: e.target.value })} placeholder="Kenya" /></Field>
        {error && <ErrorNote message="Update failed" detail={error} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="check" loading={save.isPending} disabled={!value.name || value.name.length < 2} onClick={() => save.mutate()}>Save changes</Button>
        </div>
      </div>
    </Dialog>
  );
}

function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ email: "", role: "BUYER", title: "" });
  const [error, setError] = useState<string | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const invite = useMutation({
    mutationFn: () => api.post<{ inviteToken?: string }>("/api/v1/organization", { action: "invite", ...form }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["org"] });
      if (data.inviteToken) {
        // One-time acceptance link (7-day expiry) — shown only here, never stored.
        setInviteLink(`${window.location.origin}/invite?token=${data.inviteToken}`);
      } else {
        toast("ok", "Member added", "They can sign in with this email immediately (demo provisioning).");
        onClose();
      }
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
        {inviteLink && (
          <div className="rounded-[10px] border border-[rgba(98,199,149,0.3)] bg-[rgba(98,199,149,0.06)] px-4 py-3">
            <p className="text-[12.5px] text-[#8FDCC0] mb-2">Invite created (membership pending). Share this one-time link — it expires in 7 days and is shown only now:</p>
            <div className="flex gap-2">
              <Input readOnly value={inviteLink} className="flex-1" />
              <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(inviteLink); toast("ok", "Link copied"); }}>Copy</Button>
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{inviteLink ? "Done" : "Cancel"}</Button>
          {!inviteLink && <Button glyph="plus" loading={invite.isPending} disabled={!form.email} onClick={() => invite.mutate()}>Invite</Button>}
        </div>
      </div>
    </Dialog>
  );
}
