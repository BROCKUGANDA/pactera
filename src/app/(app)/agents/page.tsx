"use client";

// AgentOS — agent registry, policy-bound authority, permission matrix,
// execution log with policy decisions, policy simulator.
// Agents never hold financial authority: consequential actions require the
// human approval gate regardless of what an agent requests.

import React, { useState, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, Field, Input, Select, StateChip, Skeleton, EmptyState, Dialog, Rise, MonoId, ErrorNote } from "@/components/ui";
import { AgentPermissionMatrix } from "@/components/widgets2";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { MeterBar } from "@/components/bits";
import { toMinor, formatMinor } from "@/lib/money";

interface Policy {
  version: number; maxTxAmountMinor: string; dailyBudgetMinor: string; monthlyBudgetMinor: string;
  approvedAssets: string; approvedRecipients: string; permittedOperations: string;
  approvalThresholdMinor: string; requiresHumanApproval: boolean; expiresAt?: string;
}
interface Agent {
  id: string; name: string; kind: string; status: string; publicKey: string; note: string;
  policy?: Policy; createdAt: string;
  executions: { id: string; tool: string; status: string; policyDecision: string; createdAt: string }[];
  spend?: { id: string; periodKind: string; periodKey: string; spentMinor: string; txCount: number }[];
}
interface Execution {
  id: string; tool: string; status: string; input: string; output: string; policyDecision: string; createdAt: string;
  agent: { name: string; kind: string };
}

const KIND_OPERATIONS: Record<string, string[]> = {
  PROCUREMENT: ["rfq.create", "supplier.search", "quote.request"],
  NEGOTIATION: ["quote.evaluate", "counteroffer.draft"],
  AGREEMENT: ["agreement.draft", "agreement.read"],
  TREASURY: ["treasury.observe", "forecast.compute"],
  SETTLEMENT: ["settlement.prepare"],
  VERIFICATION: ["evidence.precheck", "completeness.evaluate"],
  RISK: ["anomaly.scan", "policy.evaluate"],
  COMPLIANCE: ["screening.run", "policy.evaluate"],
  RECONCILIATION: ["reconciliation.match", "ledger.observe"],
  NETWORK: ["integration.health", "webhook.test"],
};

export default function AgentsPage() {
  const qc = useQueryClient();
  const [registerOpen, setRegisterOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [simOpen, setSimOpen] = useState(false);

  // ?new=1 deep-link from the command palette opens the register dialog
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("new") === "1") setRegisterOpen(true);
  }, []);

  const agents = useQuery<{ agents: Agent[] }>({ queryKey: ["agents"], queryFn: () => api.get("/api/v1/agents") });
  const executions = useQuery<{ executions: Execution[] }>({ queryKey: ["agent-executions"], queryFn: () => api.get("/api/v1/agents?view=executions") });
  const approvals = useQuery<{ approvals: { id: string; kind: string; objectRef: string; summary: string; requiredRole: string; status: string; createdAt: string; decidedBy?: { user?: { name: string } } }[] }>({
    queryKey: ["approvals"], queryFn: () => api.get("/api/v1/approvals"), refetchInterval: 20000,
  });
  const agent = agents.data?.agents.find((a) => a.id === selected);
  const pendingApprovals = useMemo(
    () => (approvals.data?.approvals ?? []).filter((ap) => ap.status === "PENDING"),
    [approvals.data]
  );

  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/agents/${id}`),
    onSuccess: () => {
      toast("ok", "Agent revoked", "Its policy is revoked — every future action will be blocked by policy.");
      qc.invalidateQueries({ queryKey: ["agents"] });
    },
    onError: (e) => toast("err", "Revocation failed", (e as ApiError).message),
  });

  const toggleStatus = useMutation({
    mutationFn: (v: { id: string; action: "suspend" | "resume" }) => api.put(`/api/v1/agents/${v.id}`, { action: v.action }),
    onSuccess: (r) => {
      toast("ok", `Agent ${(r as { status: string }).status.toLowerCase()}`, "The deterministic policy envelope still applies on every attempt.");
      qc.invalidateQueries({ queryKey: ["agents"] });
    },
    onError: (e) => toast("err", "Status change failed", (e as ApiError).message),
  });

  const executePaid = useMutation({
    mutationFn: (v: { id: string; kind: "x402" | "mpp-charge" }) =>
      api.post<{ txHash: string }>(`/api/v1/agents/${v.id}/execute`, { kind: v.kind }),
    onSuccess: (r, v) => {
      toast("ok", `${v.kind} purchase settled`, r.txHash);
      qc.invalidateQueries({ queryKey: ["agents"] });
      qc.invalidateQueries({ queryKey: ["agent-executions"] });
    },
    onError: (e) => toast("err", "Paid purchase failed", (e as ApiError).message),
  });

  const decide = useMutation({
    mutationFn: (v: { approvalId: string; decision: "APPROVED" | "REJECTED" }) => api.post("/api/v1/approvals", v),
    onSuccess: (r) => {
      toast("ok", `Approval ${(r as { status: string }).status.toLowerCase()}`, "The gate is recorded — authorized instructions may proceed.");
      qc.invalidateQueries({ queryKey: ["approvals"] });
      qc.invalidateQueries({ queryKey: ["instructions"] });
    },
    onError: (e) => toast("err", "Decision failed", (e as ApiError).message),
  });

  return (
    <div>
      <PageHeader
        glyph="agent"
        breadcrumb="AgentOS"
        title="Autonomous Commercial Workforce"
        subtitle="Policy-bound agents: decision-making is separated from financial authority — budgets, allowlists and approval thresholds are enforced deterministically"
        actions={
          <>
            <a href="/api/v1/export/agents" download className="inline-flex">
              <Button variant="ghost" size="sm" glyph="evidence">Export</Button>
            </a>
            <Button variant="ghost" glyph="authorization" onClick={() => setSimOpen(true)}>Policy simulator</Button>
            <Button glyph="plus" onClick={() => setRegisterOpen(true)}>Register agent</Button>
          </>
        }
      />

      {/* Approval inbox — the human gate for consequential agent actions */}
      {pendingApprovals.length > 0 && (
        <div className="panel panel-glow px-5 py-4 mb-5 border-l-2 !border-l-[#DCB264]">
          <div className="flex items-center gap-2 mb-3">
            <Glyph name="authorization" size={16} className="text-[#DCB264]" />
            <p className="text-[13.5px] font-semibold text-[#F5F2E8]">Approval inbox — {pendingApprovals.length} waiting on a human decision</p>
          </div>
          <div className="flex flex-col gap-2">
            {pendingApprovals.slice(0, 5).map((ap) => (
              <div key={ap.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[10px] border border-[rgba(151,161,139,0.14)] px-3.5 py-2.5">
                <span className="chip chip-hold">{ap.kind.replaceAll("_", " ").toLowerCase()}</span>
                <span className="text-[12.5px] text-[#C8CCBB] min-w-0 flex-1 truncate">{ap.summary || ap.objectRef}</span>
                <span className="text-[10.5px] text-[#6E7A62]">needs {ap.requiredRole}</span>
                <div className="flex gap-1.5">
                  <Button size="sm" glyph="check" loading={decide.isPending} onClick={() => decide.mutate({ approvalId: ap.id, decision: "APPROVED" })}>Approve</Button>
                  <Button size="sm" variant="danger" glyph="close" loading={decide.isPending} onClick={() => decide.mutate({ approvalId: ap.id, decision: "REJECTED" })}>Reject</Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {agents.error && <ErrorNote message="Agents failed to load" detail={agents.error.message} />}
      {agents.isLoading && <Skeleton h={200} />}
      {agents.data?.agents.length === 0 && (
        <EmptyState glyph="agent" title="No agents registered" detail="Register an agent with explicit permissions, budgets and approval thresholds. Its authority can never exceed its policy." />
      )}

      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-3">
          {agents.data?.agents.map((ag, i) => {
            const ops = JSON.parse(ag.policy?.permittedOperations ?? "[]") as string[];
            return (
              <Rise key={ag.id} i={i}>
                <button
                  onClick={() => setSelected(ag.id === selected ? null : ag.id)}
                  className={`panel px-5 py-4 w-full text-left transition-colors ${selected === ag.id ? "border-[rgba(180,155,217,0.5)]" : ""}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-9 h-9 rounded-[10px] panel flex items-center justify-center text-[#B49BD9]"><Glyph name="agent" size={18} /></span>
                      <div className="min-w-0">
                        <p className="text-[14px] text-[#F5F2E8] font-medium truncate">{ag.name}</p>
                        <p className="text-[11px] text-[#6E7A62]">{ag.kind} · policy v{ag.policy?.version ?? "—"} · <MonoId value={ag.publicKey} display={6} /></p>
                      </div>
                    </div>
                    <StateChip state={ag.status} pulse={ag.status === "ACTIVE"} />
                  </div>
                  {ag.policy && (
                    <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-[#97A18B]">
                      <span>Max tx <span className="tabular text-[#C8CCBB]">{formatMinor(ag.policy.maxTxAmountMinor, "XLM")} XLM</span></span>
                      <span>Daily <span className="tabular text-[#C8CCBB]">{formatMinor(ag.policy.dailyBudgetMinor, "XLM")}</span></span>
                      <span>Approval above <span className="tabular text-[#DCB264]">{formatMinor(ag.policy.approvalThresholdMinor, "XLM")}</span></span>
                    </div>
                  )}
                  {(() => {
                    const todayKey = new Date().toISOString().slice(0, 10);
                    const todaySpend = ag.spend?.find((s) => s.periodKind === "DAY" && s.periodKey === todayKey);
                    if (!ag.policy || !todaySpend || todaySpend.spentMinor === "0") return null;
                    return (
                      <div className="mt-2.5">
                        <MeterBar used={Number(todaySpend.spentMinor)} limit={Number(ag.policy.dailyBudgetMinor)} height={6} />
                      </div>
                    );
                  })()}
                  <div className="mt-2.5"><AgentPermissionMatrix permitted={ops} kind={ag.kind} /></div>
                </button>
              </Rise>
            );
          })}
        </div>

        <div className="flex flex-col gap-4">
          {agent && (
            <Panel title={agent.name} glyph="agent" subtitle={`${agent.kind} · ${agent.status}`}>
              <div className="flex flex-col gap-3 text-[12px]">
                <div className="grid grid-cols-2 gap-2">
                  <div className="panel px-3 py-2"><p className="text-[10.5px] text-[#6E7A62]">Monthly budget</p><p className="tabular text-[#C8CCBB]">{agent.policy ? `${formatMinor(agent.policy.monthlyBudgetMinor, "XLM")} XLM` : "—"}</p></div>
                  <div className="panel px-3 py-2"><p className="text-[10.5px] text-[#6E7A62]">Human approval</p><p className="text-[#C8CCBB]">{agent.policy?.requiresHumanApproval ? "required" : "not required"}</p></div>
                </div>
                <p className="text-[#97A18B] leading-relaxed">
                  The agent cannot raise its own limits, grant itself permissions, or settle disputed work. Any action outside{" "}
                  <span className="mono text-[10.5px] text-[#B49BD9]">permittedOperations</span> is blocked and logged.
                </p>
                <div className="flex flex-wrap gap-2">
                  {agent.status === "ACTIVE" && (
                    <Button size="sm" variant="subtle" glyph="lock" loading={toggleStatus.isPending} onClick={() => toggleStatus.mutate({ id: agent.id, action: "suspend" })}>Suspend</Button>
                  )}
                  {agent.status === "SUSPENDED" && (
                    <Button size="sm" glyph="check" loading={toggleStatus.isPending} onClick={() => toggleStatus.mutate({ id: agent.id, action: "resume" })}>Resume</Button>
                  )}
                  {agent.status === "ACTIVE" && (
                    <>
                      <Button size="sm" variant="gold" glyph="settlement" loading={executePaid.isPending} onClick={() => executePaid.mutate({ id: agent.id, kind: "x402" })}>Buy data · x402 $0.05</Button>
                      <Button size="sm" variant="ghost" glyph="pulse" loading={executePaid.isPending} onClick={() => executePaid.mutate({ id: agent.id, kind: "mpp-charge" })}>Buy data · MPP $0.001</Button>
                    </>
                  )}
                  <Button size="sm" variant="danger" glyph="lock" loading={revoke.isPending} onClick={() => revoke.mutate(agent.id)}>Revoke agent</Button>
                </div>
              </div>
            </Panel>
          )}
          <Panel title="Execution log" glyph="audit" subtitle="Tool calls with the recorded policy decision for each">
            <div className="flex flex-col gap-2 max-h-[420px] overflow-y-auto">
              {executions.data?.executions.length === 0 && <p className="text-[12px] text-[#6E7A62]">No executions yet.</p>}
              {executions.data?.executions.map((e) => (
                <div key={e.id} className="rounded-[10px] border border-[rgba(151,161,139,0.12)] px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="mono text-[11px] text-[#C8CCBB] truncate">{e.tool}</span>
                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                      e.status === "OK" ? "text-[#62C795] bg-[rgba(98,199,149,0.1)]" :
                      e.status === "BLOCKED_BY_POLICY" ? "text-[#E4656F] bg-[rgba(228,101,111,0.1)]" :
                      e.status === "REQUIRES_APPROVAL" ? "text-[#DCB264] bg-[rgba(220,178,100,0.1)]" : "text-[#6E7A62]"}`}>
                      {e.status.replace(/_/g, " ")}
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[#6E7A62] mt-1">{e.agent.name} · {e.createdAt.slice(0, 16).replace("T", " ")}</p>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>

      <RegisterDialog open={registerOpen} onClose={() => setRegisterOpen(false)} />
      <SimulatorDialog agents={agents.data?.agents ?? []} open={simOpen} onClose={() => setSimOpen(false)} />
    </div>
  );
}

function RegisterDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: "", kind: "PROCUREMENT", maxTx: "500", daily: "2000", monthly: "20000", threshold: "200" });
  const [error, setError] = useState<string | null>(null);
  const ops = KIND_OPERATIONS[form.kind] ?? [];
  const create = useMutation({
    mutationFn: () =>
      api.post("/api/v1/agents", {
        name: form.name,
        kind: form.kind,
        note: "",
        policy: {
          maxTxAmountMinor: toMinor(form.maxTx || "0"),
          dailyBudgetMinor: toMinor(form.daily || "0"),
          monthlyBudgetMinor: toMinor(form.monthly || "0"),
          approvedAssets: ["XLM"],
          approvedRecipients: [],
          permittedOperations: ops,
          approvalThresholdMinor: toMinor(form.threshold || "0"),
          requiresHumanApproval: true,
          expiresAt: null,
        },
      }),
    onSuccess: (r) => {
      toast("ok", `Agent ${(r as { publicKey: string }).publicKey.slice(0, 8)}… registered`, "Policy v1 active. Try blocking it in the simulator.");
      qc.invalidateQueries({ queryKey: ["agents"] });
      onClose();
    },
    onError: (e) => setError((e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="Register agent" description="A Stellar identity keypair is generated and the policy below becomes the agent's hard boundary.">
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Helios procurement agent" /></Field>
          <Field label="Kind">
            <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} options={Object.keys(KIND_OPERATIONS).map((k) => ({ value: k, label: k }))} />
          </Field>
        </div>
        <div className="grid grid-cols-4 gap-3">
          <Field label="Max tx (XLM)"><Input type="number" value={form.maxTx} onChange={(e) => setForm({ ...form, maxTx: e.target.value })} /></Field>
          <Field label="Daily (XLM)"><Input type="number" value={form.daily} onChange={(e) => setForm({ ...form, daily: e.target.value })} /></Field>
          <Field label="Monthly (XLM)"><Input type="number" value={form.monthly} onChange={(e) => setForm({ ...form, monthly: e.target.value })} /></Field>
          <Field label="Approval > (XLM)"><Input type="number" value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} /></Field>
        </div>
        <div className="panel px-3.5 py-3">
          <p className="field-label">Permitted operations (fixed by agent kind)</p>
          <AgentPermissionMatrix permitted={ops} kind={form.kind} />
        </div>
        {error && <ErrorNote message="Registration failed" detail={error} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="agent" loading={create.isPending} disabled={!form.name} onClick={() => create.mutate()}>Generate identity & register</Button>
        </div>
      </div>
    </Dialog>
  );
}

function SimulatorDialog({ agents, open, onClose }: { agents: Agent[]; open: boolean; onClose: () => void }) {
  const [form, setForm] = useState({ agentId: "", operation: "rfq.create", amount: "" });
  const [decision, setDecision] = useState<{ allowed: boolean; requiresHumanApproval: boolean; reasons: string[]; policyVersion: number } | null>(null);
  const simulate = useMutation({
    mutationFn: () => api.post(`/api/v1/agents/${form.agentId}`, { operation: form.operation, amountMinor: form.amount ? toMinor(form.amount) : undefined, assetCode: "XLM" }),
    onSuccess: (r) => setDecision(r as typeof decision),
    onError: (e) => toast("err", "Simulation failed", (e as ApiError).message),
  });
  const selected = agents.find((a) => a.id === form.agentId);
  const attempted = form.operation ? [form.operation] : [];
  return (
    <Dialog open={open} onOpenChange={onClose} title="Policy simulator" description="Evaluates an attempted action against the agent's policy WITHOUT executing it. The decision is logged as an execution record." wide>
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-3 gap-3">
          <Field label="Agent">
            <Select value={form.agentId} onChange={(e) => setForm({ ...form, agentId: e.target.value })} options={[
              { value: "", label: "Select agent…" },
              ...agents.map((a) => ({ value: a.id, label: `${a.name} (${a.kind})` })),
            ]} />
          </Field>
          <Field label="Operation"><Input value={form.operation} onChange={(e) => setForm({ ...form, operation: e.target.value })} /></Field>
          <Field label="Amount (XLM, optional)"><Input type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
        </div>
        {selected && <AgentPermissionMatrix permitted={JSON.parse(selected.policy?.permittedOperations ?? "[]")} attempted={attempted} kind={selected.kind} />}
        <Button glyph="shield" loading={simulate.isPending} disabled={!form.agentId} onClick={() => simulate.mutate()}>Evaluate policy</Button>
        {decision && (
          <div className={`rounded-[12px] border px-4 py-3.5 ${decision.allowed ? (decision.requiresHumanApproval ? "border-[rgba(220,178,100,0.4)] bg-[rgba(220,178,100,0.06)]" : "border-[rgba(98,199,149,0.4)] bg-[rgba(98,199,149,0.06)]") : "border-[rgba(228,101,111,0.4)] bg-[rgba(228,101,111,0.06)]"}`}>
            <p className="text-[13px] font-semibold">
              {decision.allowed ? (decision.requiresHumanApproval ? "ALLOWED — human approval required" : "ALLOWED") : "BLOCKED BY POLICY"}
              <span className="ml-2 text-[11px] text-[#97A18B]">policy v{decision.policyVersion}</span>
            </p>
            <ul className="mt-2 text-[12px] text-[#C8CCBB] list-disc pl-5">
              {decision.reasons.map((r) => <li key={r}>{r}</li>)}
              {decision.reasons.length === 0 && <li>All deterministic checks passed</li>}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
