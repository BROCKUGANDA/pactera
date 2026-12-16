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
                ? "text-[#62C795] border-[rgba(98,199,149,0.35)] bg-[rgba(98,199,149,0.07)]"
                : tried
                  ? "text-[#E4656F] border-[rgba(228,101,111,0.4)] bg-[rgba(228,101,111,0.08)]"
                  : "text-[#6E7A62] border-[rgba(151,161,139,0.16)]"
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
      {counterparties.length === 0 && <p className="text-[12.5px] text-[#6E7A62]">No outstanding buyer exposure.</p>}
      {counterparties.map((c, i) => (
        <div key={c.counterparty}>
          <div className="flex items-center justify-between text-[12px] mb-1">
            <span className="text-[#C8CCBB]">{c.counterparty}</span>
            <span className="tabular text-[#DCB264]">{c.display}</span>
          </div>
          <div className="h-[7px] rounded-full bg-[rgba(41,51,31,0.5)] overflow-hidden">
            <motion.div
              className="h-full rounded-full bg-gradient-to-r from-[#DCB264] to-[#B49BD9]"
              initial={{ width: 0 }}
              animate={{ width: `${max === 0 ? 0 : Math.max(4, (Number(BigInt(c.exposureMinor)) / max) * 100)}%` }}
              transition={{ duration: 0.7, delay: i * 0.06, ease: [0.22, 1, 0.36, 1] }}
            />
          </div>
        </div>
      ))}
      {exposureDisplay && (
        <p className="text-[11px] text-[#6E7A62] mt-1">Total buyer exposure: <span className="text-[#DCB264] tabular">{exposureDisplay}</span></p>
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
  "agreement.created": { glyph: "agreement", color: "#E88A5C" },
  "agreement.accepted": { glyph: "agreement", color: "#E88A5C" },
  "agreement.funded": { glyph: "escrow", color: "#58D9A0" },
  "agreement.completed": { glyph: "check", color: "#62C795" },
  "evidence.submitted": { glyph: "evidence", color: "#DCB264" },
  "evidence.verified": { glyph: "verification", color: "#58D9A0" },
  "evidence.rejected": { glyph: "close", color: "#E4656F" },
  "settlement.authorized": { glyph: "authorization", color: "#B49BD9" },
  "settlement.submitted": { glyph: "settlement", color: "#B49BD9" },
  "settlement.confirmed": { glyph: "pulse", color: "#62C795" },
  "settlement.failed": { glyph: "warning", color: "#E4656F" },
  "settlement.refunded": { glyph: "liquidity", color: "#DCB264" },
  "dispute.opened": { glyph: "dispute", color: "#E4656F" },
  "dispute.resolved": { glyph: "check", color: "#62C795" },
  "agent.execution": { glyph: "agent", color: "#B49BD9" },
  "agent.blocked": { glyph: "lock", color: "#E4656F" },
  "agent.registered": { glyph: "agent", color: "#B49BD9" },
};

export function ActivityTimeline({ events, max = 14 }: { events: TimelineEvent[]; max?: number }) {
  return (
    <div className="relative pl-6">
      <div className="absolute left-[9px] top-1 bottom-1 w-[1.5px] bg-[rgba(151,161,139,0.15)]" />
      <div className="flex flex-col gap-3.5">
        {events.slice(0, max).map((e, i) => {
          const meta = TOPIC_GLYPH[e.topic] ?? { glyph: "orbit" as const, color: "#6E7A62" };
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
                style={{ color: meta.color, borderColor: `${meta.color}55`, background: "rgba(11,14,9,0.95)" }}
              >
                <Glyph name={meta.glyph} size={11} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] text-[#F5F2E8]">{detail.title}</p>
                <p className="text-[11px] text-[#6E7A62] mono">{e.createdAt.slice(0, 16).replace("T", " ")} · {e.topic}</p>
                {detail.note && <p className="text-[11.5px] text-[#97A18B] mt-0.5">{detail.note}</p>}
              </div>
            </motion.div>
          );
        })}
        {events.length === 0 && <p className="text-[12.5px] text-[#6E7A62] py-3">No activity yet.</p>}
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
    ["Amount", <span key="a" className="tabular text-[#58D9A0]">{formatMinor(amountMinor, assetCode)} {assetCode}</span>],
    ["Network fee", feeMinor ? <span key="f" className="tabular">{formatMinor(feeMinor, "XLM")} XLM</span> : <span key="f">0.001 XLM</span>],
    ["From", <MonoId key="fr" value={from} display={12} />],
    ["To", <MonoId key="t" value={to} display={12} />],
    ["Memo", memo ?? "—"],
    ["Confirmed at", issuedAt ? new Date(issuedAt).toLocaleString() : "—"],
  ];
  return (
    <div className="rounded-[12px] border border-[rgba(232,138,92,0.14)] bg-[rgba(11,14,9,0.55)] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-[rgba(151,161,139,0.12)] flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-[0.1em] uppercase text-[#97A18B] flex items-center gap-2">
          <Glyph name="pulse" size={14} className="text-[#E88A5C]" /> Transaction Inspector
        </span>
        <a href={`https://stellar.expert/explorer/testnet/tx/${txHash}`} target="_blank" rel="noreferrer" className="text-[11.5px] text-[#82AEDC] hover:underline inline-flex items-center gap-1">
          Stellar explorer <Glyph name="external" size={11} />
        </a>
      </div>
      <table className="data-table">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}><td className="!py-2 !px-4 text-[11.5px] text-[#97A18B] w-36">{k}</td><td className="!py-2 !px-4">{v}</td></tr>
          ))}
        </tbody>
      </table>
      {executor && <p className="px-4 py-2 text-[10.5px] text-[#6E7A62] border-t border-[rgba(151,161,139,0.08)]">Executor: {executor}</p>}
    </div>
  );
}

// ── Integration Health Monitor ────────────────────────────────────────────────

export function IntegrationHealthMonitor({
  reports,
}: {
  reports: { key: string; name: string; status: string; latencyMs?: number; detail: string }[];
}) {
  const color = (s: string) => (s === "HEALTHY" ? "#62C795" : s === "DEGRADED" ? "#DFA84E" : s === "DOWN" ? "#E4656F" : "#6E7A62");
  return (
    <div className="flex flex-col gap-1">
      {reports.map((r) => (
        <div key={r.key} className="flex items-center gap-3 px-3 py-2 rounded-[10px] hover:bg-[rgba(26,34,20,0.5)] transition-colors">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color(r.status), boxShadow: `0 0 8px ${color(r.status)}` }} />
          <span className="text-[12.5px] text-[#F5F2E8] w-44 truncate">{r.name}</span>
          <span className="text-[11px] w-24" style={{ color: color(r.status) }}>{r.status}</span>
          <span className="text-[11px] text-[#97A18B] tabular w-16 text-right">{r.latencyMs ?? "–"} ms</span>
          <span className="text-[11px] text-[#6E7A62] truncate flex-1">{r.detail}</span>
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
        return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="rgba(232,138,92,0.3)" strokeWidth={Math.max(1, e.strength * 1.5)} className="flow-line" />;
      })}
      {nodes.map((n) => {
        const p = pos.get(n.id)!;
        const color = n.role === "BUYER" ? "#E88A5C" : n.role === "SUPPLIER" ? "#58D9A0" : n.role === "VERIFIER" ? "#B49BD9" : "#DCB264";
        return (
          <g key={n.id}>
            <circle cx={p.x} cy={p.y} r={8 + Math.min(8, n.activity)} fill="rgba(18,23,16,0.95)" stroke={color} strokeWidth="1.6" />
            <circle cx={p.x} cy={p.y} r="3" fill={color} />
            <text x={p.x} y={p.y - 14} fontSize="9.5" textAnchor="middle" fill="#C8CCBB" fontFamily="var(--font-body)">{n.name.slice(0, 22)}</text>
          </g>
        );
      })}
      <circle cx={cx} cy={cy} r="12" fill="rgba(11,14,9,0.9)" stroke="#E88A5C" strokeWidth="1.4" />
      <text x={cx} y={cy + 3} fontSize="8" textAnchor="middle" fill="#E88A5C" fontFamily="var(--font-mono)">NET</text>
    </svg>
  );
}

// ── Methodology disclosure line (Intelligence honesty rule) ───────────────────

export function MethodologyNote({ source, freshness, methodology }: { source: string; freshness: string; methodology: string }) {
  return (
    <p className="text-[11px] text-[#6E7A62] leading-relaxed border-t border-[rgba(151,161,139,0.1)] pt-2.5 mt-3">
      <span className="text-[#97A18B] font-semibold">Method</span> · {methodology}{" "}
      <span className="text-[#97A18B] font-semibold">Source</span> · {source} · <span className="text-[#97A18B] font-semibold">Freshness</span> · {freshness}
    </p>
  );
}

export { StateChip, MonoId, Panel, formatMinor };
