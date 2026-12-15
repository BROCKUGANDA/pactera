"use client";

// Signature widgets — part 2: permission matrix, exposure map, timeline,
// transaction inspector, integration health, cross-org activity graph.

import React from "react";
import { motion } from "framer-motion";
import { Glyph } from "@/components/glyphs";
import { StateChip, MonoId, Panel } from "@/components/ui";
import { formatMinor } from "@/lib/money";

// ── Agent Permission Matrix ───────────────────────────────────────────────────

export function AgentPermissionMatrix({
  permitted, attempted, kind,
}: {
  permitted: string[];
  attempted?: string[];
  kind: string;
}) {
  const all = [...new Set([...permitted, ...(attempted ?? [])])].sort();
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((op) => {
        const allowed = permitted.includes(op);
        const tried = (attempted ?? []).includes(op);
        return (
          <span
            key={op}
            className={`mono text-[10.5px] px-2 py-1 rounded-md border ${
              allowed
                ? "text-[#35C995] border-[rgba(53,201,149,0.35)] bg-[rgba(53,201,149,0.07)]"
                : tried
                  ? "text-[#FF647C] border-[rgba(255,100,124,0.4)] bg-[rgba(255,100,124,0.08)]"
                  : "text-[#55648A] border-[rgba(124,141,176,0.16)]"
            }`}
            title={allowed ? `Permitted for ${kind} agents` : tried ? "Attempted and blocked by policy" : "Not permitted"}
          >
            {allowed ? "✓" : tried ? "✕" : "·"} {op}
          </span>
        );
      })}
    </div>
  );
}

// ── Treasury Exposure Map ─────────────────────────────────────────────────────

export function TreasuryExposureMap({
  counterparties, exposureDisplay,
}: {
  counterparties: { counterparty: string; display: string; exposureMinor: string }[];
  exposureDisplay?: string;
}) {
  const max = counterparties.length ? Math.max(...counterparties.map((c) => Number(BigInt(c.exposureMinor)))) : 0;
  return (
    <div className="flex flex-col gap-3">
      {counterparties.length === 0 && <p className="text-[12.5px] text-[#55648A]">No outstanding buyer exposure.</p>}
      {counterparties.map((c, i) => (
        <div key={c.counterparty}>
          <div className="flex items-center justify-between text-[12px] mb-1">
            <span className="text-[#B8C4DE]">{c.counterparty}</span>
            <span className="tabular text-[#F2BC68]">{c.display}</span>
          </div>
          <div className="h-[7px] rounded-full bg-[rgba(38,52,75,0.5)] overflow-hidden">
            <motion.div
              className="h-full rounded-full bg-gradient-to-r from-[#F2BC68] to-[#9B83FF]"
              initial={{ width: 0 }}
              animate={{ width: `${max === 0 ? 0 : Math.max(4, (Number(BigInt(c.exposureMinor)) / max) * 100)}%` }}
              transition={{ duration: 0.7, delay: i * 0.06, ease: [0.22, 1, 0.36, 1] }}
            />
          </div>
        </div>
      ))}
      {exposureDisplay && (
        <p className="text-[11px] text-[#55648A] mt-1">Total buyer exposure: <span className="text-[#F2BC68] tabular">{exposureDisplay}</span></p>
      )}
    </div>
  );
}

// ── Financial Activity Timeline ───────────────────────────────────────────────

export interface TimelineEvent {
  id: string;
  topic: string;
  createdAt: string;
  payload: Record<string, unknown>;
  aggregateType?: string;
}

const TOPIC_GLYPH: Record<string, { glyph: Parameters<typeof Glyph>[0]["name"]; color: string }> = {
  "agreement.created": { glyph: "agreement", color: "#45E4FF" },
  "agreement.accepted": { glyph: "agreement", color: "#45E4FF" },
  "agreement.funded": { glyph: "escrow", color: "#27D7B0" },
  "agreement.completed": { glyph: "check", color: "#35C995" },
  "evidence.submitted": { glyph: "evidence", color: "#F2BC68" },
  "evidence.verified": { glyph: "verification", color: "#27D7B0" },
  "evidence.rejected": { glyph: "close", color: "#FF647C" },
  "settlement.authorized": { glyph: "authorization", color: "#9B83FF" },
  "settlement.submitted": { glyph: "settlement", color: "#9B83FF" },
  "settlement.confirmed": { glyph: "pulse", color: "#35C995" },
  "settlement.failed": { glyph: "warning", color: "#FF647C" },
  "settlement.refunded": { glyph: "liquidity", color: "#F2BC68" },
  "dispute.opened": { glyph: "dispute", color: "#FF647C" },
  "dispute.resolved": { glyph: "check", color: "#35C995" },
  "agent.execution": { glyph: "agent", color: "#9B83FF" },
  "agent.blocked": { glyph: "lock", color: "#FF647C" },
  "agent.registered": { glyph: "agent", color: "#9B83FF" },
};

export function ActivityTimeline({ events, max = 14 }: { events: TimelineEvent[]; max?: number }) {
  return (
    <div className="relative pl-6">
      <div className="absolute left-[9px] top-1 bottom-1 w-[1.5px] bg-[rgba(124,141,176,0.15)]" />
      <div className="flex flex-col gap-3.5">
        {events.slice(0, max).map((e, i) => {
          const meta = TOPIC_GLYPH[e.topic] ?? { glyph: "orbit" as const, color: "#55648A" };
          const detail = summarizeEvent(e);
          return (
            <motion.div
              key={e.id}
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: i * 0.035, duration: 0.25 }}
              className="relative flex items-start gap-3"
            >
              <span
                className="absolute -left-6 top-0.5 w-5 h-5 rounded-full flex items-center justify-center border"
                style={{ color: meta.color, borderColor: `${meta.color}55`, background: "rgba(8,11,22,0.95)" }}
              >
                <Glyph name={meta.glyph} size={11} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] text-[#F2F6FF]">{detail.title}</p>
                <p className="text-[11px] text-[#55648A] mono">{e.createdAt.slice(0, 16).replace("T", " ")} · {e.topic}</p>
                {detail.note && <p className="text-[11.5px] text-[#7C8DB0] mt-0.5">{detail.note}</p>}
              </div>
            </motion.div>
          );
        })}
        {events.length === 0 && <p className="text-[12.5px] text-[#55648A] py-3">No activity yet.</p>}
      </div>
    </div>
  );
}

function summarizeEvent(e: TimelineEvent): { title: string; note?: string } {
  const p = e.payload ?? {};
  const amount = typeof p.amountMinor === "string" ? `${formatMinor(p.amountMinor, "XLM")} XLM` : undefined;
  switch (e.topic) {
    case "agreement.created": return { title: `Agreement ${p.reference ?? ""} created`, note: typeof p.title === "string" ? p.title : undefined };
    case "agreement.accepted": return { title: "Agreement accepted by participant" };
    case "agreement.funded": return { title: `Escrow funded — ${amount}`, note: p.txHash ? `tx ${String(p.txHash).slice(0, 14)}…` : undefined };
    case "agreement.completed": return { title: `Agreement ${p.reference ?? ""} fully settled` };
    case "evidence.submitted": return { title: `Proof bundle submitted${typeof p.obligationKey === "string" ? ` for ${p.obligationKey}` : ""}`, note: typeof p.completeness === "number" ? `Completeness ${p.completeness}%` : undefined };
    case "evidence.verified": return { title: "Evidence verified — milestone settlement-eligible" };
    case "evidence.rejected": return { title: "Evidence rejected", note: typeof p.reason === "string" ? p.reason : undefined };
    case "settlement.authorized": return { title: `Release authorized — ${amount}` };
    case "settlement.submitted": return { title: `Settlement transaction submitted — ${amount}` };
    case "settlement.confirmed": return { title: `Settlement confirmed — ${amount}`, note: p.txHash ? `tx ${String(p.txHash).slice(0, 14)}…` : undefined };
    case "settlement.failed": return { title: "Settlement failed — funds preserved", note: typeof p.reason === "string" ? p.reason : undefined };
    case "settlement.refunded": return { title: `Refund executed — ${amount}` };
    case "dispute.opened": return { title: `Dispute opened (${p.reason ?? ""})` };
    case "dispute.resolved": return { title: `Dispute resolved: ${p.outcome ?? ""}` };
    case "agent.execution": return { title: "Agent executed an authorized tool" };
    case "agent.blocked": return { title: "Agent action blocked by policy", note: Array.isArray(p.reasons) ? (p.reasons as string[]).join("; ") : undefined };
    case "agent.registered": return { title: `Agent registered: ${p.name ?? ""}` };
    default: return { title: e.topic.replace(/\./g, " · ") };
  }
}

// ── Transaction Inspector ─────────────────────────────────────────────────────

export function TransactionInspector({
  txHash, ledger, amountMinor, assetCode, from, to, memo, feeMinor, issuedAt, executor,
}: {
  txHash: string; ledger?: number; amountMinor: string; assetCode: string;
  from: string; to: string; memo?: string; feeMinor?: string; issuedAt?: string; executor?: string;
}) {
  const rows: [string, React.ReactNode][] = [
    ["Transaction hash", <MonoId key="h" value={txHash} display={16} />],
    ["Ledger", ledger ? <span key="l" className="tabular">{ledger}</span> : "—"],
    ["Amount", <span key="a" className="tabular text-[#27D7B0]">{formatMinor(amountMinor, assetCode)} {assetCode}</span>],
    ["Network fee", feeMinor ? <span key="f" className="tabular">{formatMinor(feeMinor, "XLM")} XLM</span> : <span key="f">0.001 XLM</span>],
    ["From", <MonoId key="fr" value={from} display={12} />],
    ["To", <MonoId key="t" value={to} display={12} />],
    ["Memo", memo ?? "—"],
    ["Confirmed at", issuedAt ? new Date(issuedAt).toLocaleString() : "—"],
  ];
  return (
    <div className="rounded-[12px] border border-[rgba(69,228,255,0.14)] bg-[rgba(8,11,22,0.55)] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-[rgba(124,141,176,0.12)] flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-[0.1em] uppercase text-[#7C8DB0] flex items-center gap-2">
          <Glyph name="pulse" size={14} className="text-[#45E4FF]" /> Transaction Inspector
        </span>
        <a href={`https://stellar.expert/explorer/testnet/tx/${txHash}`} target="_blank" rel="noreferrer" className="text-[11.5px] text-[#68A9FF] hover:underline inline-flex items-center gap-1">
          Stellar explorer <Glyph name="external" size={11} />
        </a>
      </div>
      <table className="data-table">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}><td className="!py-2 !px-4 text-[11.5px] text-[#7C8DB0] w-36">{k}</td><td className="!py-2 !px-4">{v}</td></tr>
          ))}
        </tbody>
      </table>
      {executor && <p className="px-4 py-2 text-[10.5px] text-[#55648A] border-t border-[rgba(124,141,176,0.08)]">Executor: {executor}</p>}
    </div>
  );
}

// ── Integration Health Monitor ────────────────────────────────────────────────

export function IntegrationHealthMonitor({
  reports,
}: {
  reports: { key: string; name: string; status: string; latencyMs?: number; detail: string }[];
}) {
  const color = (s: string) => (s === "HEALTHY" ? "#35C995" : s === "DEGRADED" ? "#F3B84F" : s === "DOWN" ? "#FF647C" : "#55648A");
  return (
    <div className="flex flex-col gap-1">
      {reports.map((r) => (
        <div key={r.key} className="flex items-center gap-3 px-3 py-2 rounded-[10px] hover:bg-[rgba(23,35,59,0.5)] transition-colors">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color(r.status), boxShadow: `0 0 8px ${color(r.status)}` }} />
          <span className="text-[12.5px] text-[#F2F6FF] w-44 truncate">{r.name}</span>
          <span className="text-[11px] w-24" style={{ color: color(r.status) }}>{r.status}</span>
          <span className="text-[11px] text-[#7C8DB0] tabular w-16 text-right">{r.latencyMs ?? "–"} ms</span>
          <span className="text-[11px] text-[#55648A] truncate flex-1">{r.detail}</span>
        </div>
      ))}
    </div>
  );
}

// ── Cross-organization Activity Graph ─────────────────────────────────────────

export function CrossOrgActivityGraph({
  nodes, edges,
}: {
  nodes: { id: string; name: string; role: string; activity: number }[];
  edges: { from: string; to: string; strength: number }[];
}) {
  const W = 460, H = 240;
  const cx = W / 2, cy = H / 2;
  const pos = new Map<string, { x: number; y: number }>();
  nodes.forEach((n, i) => {
    const angle = (2 * Math.PI * i) / Math.max(3, nodes.length) - Math.PI / 2;
    const r = 92;
    pos.set(n.id, { x: cx + Math.cos(angle) * r * 1.4, y: cy + Math.sin(angle) * r });
  });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
      {edges.map((e, i) => {
        const a = pos.get(e.from), b = pos.get(e.to);
        if (!a || !b) return null;
        return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="rgba(69,228,255,0.3)" strokeWidth={Math.max(1, e.strength * 1.5)} className="flow-line" />;
      })}
      {nodes.map((n) => {
        const p = pos.get(n.id)!;
        const color = n.role === "BUYER" ? "#45E4FF" : n.role === "SUPPLIER" ? "#27D7B0" : n.role === "VERIFIER" ? "#9B83FF" : "#F2BC68";
        return (
          <g key={n.id}>
            <circle cx={p.x} cy={p.y} r={8 + Math.min(8, n.activity)} fill="rgba(16,23,42,0.95)" stroke={color} strokeWidth="1.6" />
            <circle cx={p.x} cy={p.y} r="3" fill={color} />
            <text x={p.x} y={p.y - 14} fontSize="9.5" textAnchor="middle" fill="#B8C4DE" fontFamily="var(--font-body)">{n.name.slice(0, 22)}</text>
          </g>
        );
      })}
      <circle cx={cx} cy={cy} r="12" fill="rgba(8,11,22,0.9)" stroke="#45E4FF" strokeWidth="1.4" />
      <text x={cx} y={cy + 3} fontSize="8" textAnchor="middle" fill="#45E4FF" fontFamily="var(--font-mono)">NET</text>
    </svg>
  );
}

// ── Methodology disclosure line (Intelligence honesty rule) ───────────────────

export function MethodologyNote({ source, freshness, methodology }: { source: string; freshness: string; methodology: string }) {
  return (
    <p className="text-[11px] text-[#55648A] leading-relaxed border-t border-[rgba(124,141,176,0.1)] pt-2.5 mt-3">
      <span className="text-[#7C8DB0] font-semibold">Method</span> · {methodology}{" "}
      <span className="text-[#7C8DB0] font-semibold">Source</span> · {source} · <span className="text-[#7C8DB0] font-semibold">Freshness</span> · {freshness}
    </p>
  );
}

export { StateChip, MonoId, Panel, formatMinor };
