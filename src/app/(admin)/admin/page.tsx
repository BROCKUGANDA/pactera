"use client";

// Platform administration console — health, reconciliation risk surface,
// audit-chain verdict, and config presence (values never shown).

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { PageHeader, Panel, Stat, Skeleton, EmptyState, ErrorNote, StateChip, MonoId } from "@/components/ui";
import { IntegrationHealthMonitor } from "@/components/widgets2";

interface AdminOverview {
  probes: { key: string; name: string; status: string; latencyMs: number | null; detail: string; checkedAt: string }[];
  counts: { users: number; organizations: number; agreements: number; instructions: number; openDisputes: number };
  instructionsByStatus: Record<string, number>;
  unmatched: { id: string; orgId: string; txHash: string; agreementId: string; direction: string; amountMinor: string; status: string; note: string; observedAt: string }[];
  auditChain: { intact: boolean; brokenAtSeq?: number; checked: number };
  configPresence: Record<string, boolean>;
  network: string;
  executor: string;
}

export default function AdminPage() {
  const overview = useQuery<AdminOverview>({ queryKey: ["admin"], queryFn: () => api.get("/api/v1/admin"), refetchInterval: 60_000 });
  const data = overview.data;

  return (
    <div>
      <PageHeader
        glyph="shield"
        breadcrumb="Platform"
        title="Platform Administration"
        subtitle="Health, reconciliation risk, audit integrity and configuration presence across all tenants"
      />

      {overview.error && <ErrorNote message="Platform overview failed to load" detail={overview.error.message} />}
      {overview.isLoading && <Skeleton h={260} />}

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-6">
            <Stat label="Users" value={String(data.counts.users)} glyph="organization" />
            <Stat label="Organizations" value={String(data.counts.organizations)} glyph="network" />
            <Stat label="Agreements" value={String(data.counts.agreements)} glyph="agreement" />
            <Stat label="Instructions" value={String(data.counts.instructions)} glyph="settlement" detail={Object.entries(data.instructionsByStatus).map(([s, n]) => `${s.replace(/_/g, " ")} ${n}`).join(" · ")} />
            <Stat label="Open disputes" value={String(data.counts.openDisputes)} glyph="dispute" accent={data.counts.openDisputes > 0 ? "danger" : "plasma"} />
          </div>

          <div className="grid xl:grid-cols-2 gap-4 mb-6">
            <Panel title="Integration health" glyph="integration" subtitle={`Network ${data.network} · executor ${data.executor}`}>
              <IntegrationHealthMonitor reports={data.probes.map((p) => ({ ...p, latencyMs: p.latencyMs ?? undefined }))} />
            </Panel>
            <Panel title="Audit chain" glyph="audit" subtitle="Global hash-chain verification (batched walk)">
              {data.auditChain.intact ? (
                <p className="text-[13px] text-[#8FDCC0]">Chain intact — {data.auditChain.checked} entries verified.</p>
              ) : (
                <p className="text-[13px] text-[#EE9BA3]">
                  Chain break at seq {data.auditChain.brokenAtSeq ?? "?"} — investigate immediately ({data.auditChain.checked} entries checked).
                </p>
              )}
              <p className="text-[12px] text-[#97A18B] mt-3">
                Configuration presence: {Object.entries(data.configPresence).filter(([, v]) => v).length} of {Object.keys(data.configPresence).length} optional keys set. Values are never displayed here.
              </p>
            </Panel>
          </div>

          <Panel title="Unmatched reconciliation" glyph="warning" subtitle="On-chain movement not matched to an instruction (or instructions never observed) — newest first" flush>
            {data.unmatched.length === 0 ? (
              <EmptyState glyph="check" title="All reconciliation entries matched" detail="Internal ledger and observed Horizon/RPC events agree." />
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Status</th>
                      <th>Direction</th>
                      <th>Amount</th>
                      <th>Tx</th>
                      <th>Observed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.unmatched.map((u) => (
                      <tr key={u.id}>
                        <td><StateChip state={u.status} /></td>
                        <td>{u.direction || "—"}</td>
                        <td className="tabular">{u.amountMinor}</td>
                        <td><MonoId value={u.txHash} /></td>
                        <td className="text-[12px]">{new Date(u.observedAt).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
