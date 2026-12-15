"use client";

// AgentOS — agent registry, policy-bound authority, permission matrix,
// execution log with policy decisions, policy simulator.
// Agents never hold financial authority: consequential actions require the
// human approval gate regardless of what an agent requests.

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, Field, Input, Select, StateChip, Skeleton, EmptyState, Dialog, Rise, MonoId, ErrorNote } from "@/components/ui";
import { AgentPermissionMatrix } from "@/components/widgets2";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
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

  const agents = useQuery<{ agents: Agent[] }>({ queryKey: ["agents"], queryFn: () => api.get("/api/v1/agents") });
  const executions = useQuery<{ executions: Execution[] }>({ queryKey: ["agent-executions"], queryFn: () => api.get("/api/v1/agents?view=executions") });
  const agent = agents.data?.agents.find((a) => a.id === selected);

  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/agents/${id}`),
    onSuccess: () => {
      toast("ok", "Agent revoked", "Its policy is revoked — every future action will be blocked by policy.");
      qc.invalidateQueries({ queryKey: ["agents"] });
    },
    onError: (e) => toast("err", "Revocation failed", (e as ApiError).message),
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
            <Button variant="ghost" glyph="authorization" onClick={() => setSimOpen(true)}>Policy simulator</Button>
            <Button glyph="plus" onClick={() => setRegisterOpen(true)}>Register agent</Button>
          </>
        }
      />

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
                  className={`panel px-5 py-4 w-full text-left transition-colors ${selected === ag.id ? "border-[rgba(155,131,255,0.5)]" : ""}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-9 h-9 rounded-[10px] panel flex items-center justify-center text-[#9B83FF]"><Glyph name="agent" size={18} /></span>
                      <div className="min-w-0">
                        <p className="text-[14px] text-[#F2F6FF] font-medium truncate">{ag.name}</p>
                        <p className="text-[11px] text-[#55648A]">{ag.kind} · policy v{ag.policy?.version ?? "—"} · <MonoId value={ag.publicKey} display={6} /></p>
                      </div>
                    </div>
                    <StateChip state={ag.status} pulse={ag.status === "ACTIVE"} />
                  </div>
                  {ag.policy && (
                    <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-[#7C8DB0]">
                      <span>Max tx <span className="tabular text-[#B8C4DE]">{formatMinor(ag.policy.maxTxAmountMinor, "XLM")} XLM</span></span>
                      <span>Daily <span className="tabular text-[#B8C4DE]">{formatMinor(ag.policy.dailyBudgetMinor, "XLM")}</span></span>
                      <span>Approval above <span className="tabular text-[#F2BC68]">{formatMinor(ag.policy.approvalThresholdMinor, "XLM")}</span></span>
                    </div>
                  )}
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
                  <div className="panel px-3 py-2"><p className="text-[10.5px] text-[#55648A]">Monthly budget</p><p className="tabular text-[#B8C4DE]">{agent.policy ? `${formatMinor(agent.policy.monthlyBudgetMinor, "XLM")} XLM` : "—"}</p></div>
                  <div className="panel px-3 py-2"><p className="text-[10.5px] text-[#55648A]">Human approval</p><p className="text-[#B8C4DE]">{agent.policy?.requiresHumanApproval ? "required" : "not required"}</p></div>
                </div>
                <p className="text-[#7C8DB0] leading-relaxed">
                  The agent cannot raise its own limits, grant itself permissions, or settle disputed work. Any action outside{" "}
                  <span className="mono text-[10.5px] text-[#9B83FF]">permittedOperations</span> is blocked and logged.
                </p>
                <Button size="sm" variant="danger" glyph="lock" loading={revoke.isPending} onClick={() => revoke.mutate(agent.id)}>Revoke agent</Button>
              </div>
            </Panel>
          )}
          <Panel title="Execution log" glyph="audit" subtitle="Tool calls with the recorded policy decision for each">
            <div className="flex flex-col gap-2 max-h-[420px] overflow-y-auto">
              {executions.data?.executions.length === 0 && <p className="text-[12px] text-[#55648A]">No executions yet.</p>}
              {executions.data?.executions.map((e) => (
                <div key={e.id} className="rounded-[10px] border border-[rgba(124,141,176,0.12)] px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="mono text-[11px] text-[#B8C4DE] truncate">{e.tool}</span>
                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                      e.status === "OK" ? "text-[#35C995] bg-[rgba(53,201,149,0.1)]" :
                      e.status === "BLOCKED_BY_POLICY" ? "text-[#FF647C] bg-[rgba(255,100,124,0.1)]" :
                      e.status === "REQUIRES_APPROVAL" ? "text-[#F2BC68] bg-[rgba(242,188,104,0.1)]" : "text-[#55648A]"}`}>
                      {e.status.replace(/_/g, " ")}
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[#55648A] mt-1">{e.agent.name} · {e.createdAt.slice(0, 16).replace("T", " ")}</p>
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
          <div className={`rounded-[12px] border px-4 py-3.5 ${decision.allowed ? (decision.requiresHumanApproval ? "border-[rgba(242,188,104,0.4)] bg-[rgba(242,188,104,0.06)]" : "border-[rgba(53,201,149,0.4)] bg-[rgba(53,201,149,0.06)]") : "border-[rgba(255,100,124,0.4)] bg-[rgba(255,100,124,0.06)]"}`}>
            <p className="text-[13px] font-semibold">
              {decision.allowed ? (decision.requiresHumanApproval ? "ALLOWED — human approval required" : "ALLOWED") : "BLOCKED BY POLICY"}
              <span className="ml-2 text-[11px] text-[#7C8DB0]">policy v{decision.policyVersion}</span>
            </p>
            <ul className="mt-2 text-[12px] text-[#B8C4DE] list-disc pl-5">
              {decision.reasons.map((r) => <li key={r}>{r}</li>)}
              {decision.reasons.length === 0 && <li>All deterministic checks passed</li>}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
