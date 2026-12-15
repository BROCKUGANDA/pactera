"use client";

// ─────────────────────────────────────────────────────────────────────────────
// PACTERRA signature widgets — Orbital Agreement Card, Obligation Graph,
// Settlement Pulse, Proof Constellation, Verification Scorecard,
// Transaction Inspector, Activity Timeline, Agent Permission Matrix,
// Treasury Exposure Map, Integration Health Monitor.
// Every widget renders REAL data contracts (typed props from the API).
// ─────────────────────────────────────────────────────────────────────────────

import React, { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Glyph, GlyphName } from "@/components/glyphs";
import { StateChip, MonoId, Progress, Panel } from "@/components/ui";
import { formatMinor } from "@/lib/money";

const OBLIGATION_COLOR: Record<string, string> = {
  PENDING: "#55648A", BLOCKED: "#F3B84F", READY: "#45E4FF", IN_PROGRESS: "#F2BC68",
  EVIDENCE_SUBMITTED: "#F2BC68", IN_REVIEW: "#F2BC68", VERIFIED: "#27D7B0",
  AUTHORIZED: "#9B83FF", RELEASED: "#35C995", DISPUTED: "#FF647C",
  ON_HOLD: "#F3B84F", CANCELLED: "#55648A",
};

export interface ObligationNode {
  id: string; key: string; title: string; status: string;
  allocationMinor: string; dependsOn: string[];
  evidenceReqCount?: number; bundleCount?: number; releasedMinor?: string;
}

// ── Obligation Graph ──────────────────────────────────────────────────────────

export function ObligationGraph({
  obligations, selectedKey, onSelect, compact,
}: {
  obligations: ObligationNode[];
  selectedKey?: string;
  onSelect?: (key: string) => void;
  compact?: boolean;
}) {
  // Layered layout: depth = longest dependency chain from roots.
  const layers = useMemo(() => {
    const byKey = new Map(obligations.map((o) => [o.key, o]));
    const depth = new Map<string, number>();
    const measure = (key: string, seen: Set<string>): number => {
      if (depth.has(key)) return depth.get(key)!;
      if (seen.has(key)) return 0;
      seen.add(key);
      const deps = byKey.get(key)?.dependsOn ?? [];
      const d = deps.length === 0 ? 0 : Math.max(...deps.map((d) => measure(d, new Set(seen)))) + 1;
      depth.set(key, d);
      return d;
    };
    obligations.forEach((o) => measure(o.key, new Set()));
    const grouped = new Map<number, ObligationNode[]>();
    for (const o of obligations) {
      const d = depth.get(o.key) ?? 0;
      grouped.set(d, [...(grouped.get(d) ?? []), o]);
    }
    return [...grouped.entries()].sort((a, b) => a[0] - b[0]);
  }, [obligations]);

  const W = Math.max(680, (layers[0]?.[1]?.length ?? 1) * 150 + 240);
  const H = Math.max(compact ? 160 : 220, layers.length * (compact ? 92 : 118) + 60);

  const nodePos = new Map<string, { x: number; y: number }>();
  layers.forEach(([depth, nodes], li) => {
    const spanX = W - 140;
    nodes.forEach((o, ni) => {
      nodePos.set(o.key, {
        x: 70 + (spanX / Math.max(1, nodes.length)) * ni + spanX / Math.max(2, nodes.length * 2),
        y: 44 + li * (compact ? 92 : 118),
      });
    });
  });

  return (
    <div className="overflow-x-auto">
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ minWidth: Math.min(W, 680) }} role="img" aria-label="Obligation dependency graph">
        <defs>
          <marker id="og-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0L8 4L0 8" fill="none" stroke="#55648A" strokeWidth="1.4" />
          </marker>
          <radialGradient id="og-core" cx="50%" cy="50%">
            <stop offset="0%" stopColor="rgba(69,228,255,0.35)" />
            <stop offset="100%" stopColor="rgba(69,228,255,0)" />
          </radialGradient>
        </defs>
        {/* dependency edges */}
        {obligations.map((o) =>
          (o.dependsOn ?? []).map((dep) => {
            const from = nodePos.get(dep);
            const to = nodePos.get(o.key);
            if (!from || !to) return null;
            const depDone = ["VERIFIED", "AUTHORIZED", "RELEASED"].includes(obligations.find((x) => x.key === dep)?.status ?? "");
            return (
              <path
                key={`${dep}->${o.key}`}
                d={`M ${from.x} ${from.y + 22} C ${from.x} ${(from.y + to.y) / 2 + 18}, ${to.x} ${(from.y + to.y) / 2 - 18}, ${to.x} ${to.y - 22}`}
                fill="none"
                stroke={depDone ? "rgba(39,215,176,0.75)" : "rgba(124,141,176,0.4)"}
                strokeWidth="1.6"
                markerEnd="url(#og-arrow)"
                className={depDone ? "" : "flow-line"}
              />
            );
          })
        )}
        {/* nodes */}
        {obligations.map((o) => {
          const pos = nodePos.get(o.key)!;
          const color = OBLIGATION_COLOR[o.status] ?? "#55648A";
          const selected = selectedKey === o.key;
          return (
            <g
              key={o.id}
              transform={`translate(${pos.x},${pos.y})`}
              onClick={() => onSelect?.(o.key)}
              style={{ cursor: onSelect ? "pointer" : "default" }}
            >
              {selected && <circle r="34" fill="url(#og-core)" />}
              <rect
                x="-62" y="-24" width="124" height="48" rx="12"
                fill="rgba(16,23,42,0.9)"
                stroke={selected ? color : "rgba(124,141,176,0.25)"}
                strokeWidth={selected ? 2 : 1.2}
              />
              <circle cx="-46" cy="0" r="7" fill="rgba(8,11,22,1)" stroke={color} strokeWidth="1.8" />
              <circle cx="-46" cy="0" r="2.4" fill={color} />
              <text x="-32" y="-4" fontSize="10.5" fontWeight="700" fill="#F2F6FF" fontFamily="var(--font-body)">
                {o.key.length > 12 ? `${o.key.slice(0, 11)}…` : o.key}
              </text>
              <text x="-32" y="9" fontSize="9" fill="#7C8DB0" fontFamily="var(--font-mono)">
                {formatMinor(o.allocationMinor, "XLM")} XLM
              </text>
              <text x="-46" y="34" fontSize="8.6" fill={color} textAnchor="middle" fontFamily="var(--font-body)">
                {o.status.replace(/_/g, " ")}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ── Settlement Pulse ──────────────────────────────────────────────────────────

const PULSE_STAGES = [
  { key: "CREATED", label: "Created" },
  { key: "AUTHORIZED", label: "Authorized" },
  { key: "SUBMITTED", label: "Submitted" },
  { key: "PENDING", label: "Confirming" },
  { key: "CONFIRMED", label: "Confirmed" },
] as const;

export function SettlementPulse({ status, txHash, executor }: { status: string; txHash?: string; executor?: string }) {
  const idx = status === "CONFIRMED" ? 4 : status === "PENDING" ? 3 : status === "SUBMITTED" ? 2 : status === "AUTHORIZED" ? 1 : 0;
  const failed = status === "FAILED" || status === "CANCELLED";
  return (
    <div>
      <div className="relative flex items-center justify-between">
        <div className="absolute left-0 right-0 top-1/2 -translate-y-1/2 h-[2px] bg-[rgba(124,141,176,0.18)]" />
        {!failed && idx > 0 && (
          <motion.div
            className="absolute left-0 top-1/2 -translate-y-1/2 h-[2px] grad-transaction-flow"
            initial={{ width: 0 }}
            animate={{ width: `${(idx / (PULSE_STAGES.length - 1)) * 100}%` }}
            transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          />
        )}
        {PULSE_STAGES.map((s, i) => {
          const done = !failed && i <= idx;
          const active = !failed && i === idx && idx < 4;
          return (
            <div key={s.key} className="relative z-10 flex flex-col items-center gap-1.5" style={{ width: 76 }}>
              <motion.span
                className={`block w-3.5 h-3.5 rounded-full border-2 ${done ? "bg-[#27D7B0] border-[#27D7B0]" : "bg-[#10172A] border-[#55648A]"}`}
                animate={active ? { scale: [1, 1.35, 1], boxShadow: ["0 0 0 0 rgba(242,188,104,0.6)", "0 0 0 8px rgba(242,188,104,0)", "0 0 0 0 rgba(242,188,104,0)"] } : {}}
                transition={active ? { duration: 1.8, repeat: Infinity } : {}}
              />
              <span className={`text-[9.5px] font-semibold tracking-wide uppercase ${done ? "text-[#27D7B0]" : failed ? "text-[#55648A]" : "text-[#7C8DB0]"}`}>
                {s.label}
              </span>
            </div>
          );
        })}
      </div>
      {failed && (
        <p className="mt-3 text-[12px] text-[#FF647C] flex items-center gap-1.5">
          <Glyph name="warning" size={14} /> {status === "FAILED" ? "Settlement failed — funds preserved, recovery available" : "Cancelled"}
        </p>
      )}
      {txHash && status === "CONFIRMED" && (
        <p className="mt-3 text-[11.5px] text-[#7C8DB0] flex items-center gap-2">
          <Glyph name="check" size={13} className="text-[#35C995]" />
          <MonoId value={txHash} />
          <a href={`https://stellar.expert/explorer/testnet/tx/${txHash}`} target="_blank" rel="noreferrer" className="text-[#68A9FF] hover:underline inline-flex items-center gap-1">
            explorer <Glyph name="external" size={11} />
          </a>
        </p>
      )}
      {executor && <p className="mt-2 text-[10.5px] text-[#55648A]">Executor: {executor}</p>}
    </div>
  );
}

// ── Orbital Agreement Card ────────────────────────────────────────────────────

export function OrbitalAgreementCard({
  reference, title, status, totalMinor, currency, milestonesDone, milestonesTotal, nextObligation, supplier, onClick, executor,
}: {
  reference: string;
  title: string;
  status: string;
  totalMinor: string;
  currency: string;
  milestonesDone: number;
  milestonesTotal: number;
  nextObligation?: string;
  supplier: string;
  onClick?: () => void;
  executor?: string;
}) {
  const pct = milestonesTotal > 0 ? Math.round((milestonesDone / milestonesTotal) * 100) : 0;
  return (
    <motion.button
      onClick={onClick}
      whileHover={{ y: -3, transition: { duration: 0.18 } }}
      className="panel panel-glow text-left w-full relative overflow-hidden group"
    >
      <div className="absolute inset-x-0 top-0 h-[2px] grad-transaction-flow opacity-70" />
      <div className="p-5">
        <div className="flex items-center justify-between mb-3">
          <span className="mono text-[10.5px] tracking-[0.18em] text-[#55648A]">PACTERRA / {reference}</span>
          <StateChip state={status} pulse={["EVIDENCE_SUBMITTED", "IN_REVIEW", "AUTHORIZED"].includes(status)} />
        </div>
        <div className="flex items-baseline gap-3">
          <span className="font-display text-[26px] font-semibold text-[#F2F6FF] tabular">
            {formatMinor(totalMinor, currency)}
          </span>
          <span className="text-[12px] text-[#7C8DB0]">{currency}</span>
        </div>
        <p className="text-[13px] text-[#B8C4DE] mt-1 truncate">{title}</p>
        <p className="text-[11.5px] text-[#55648A] mt-0.5">Supplier · {supplier}</p>
        <div className="mt-4">
          <div className="flex items-center justify-between text-[11px] text-[#7C8DB0] mb-1.5">
            <span>{milestonesDone} of {milestonesTotal} milestones</span>
            <span className="tabular text-[#45E4FF]">{pct}%</span>
          </div>
          <Progress value={pct} />
        </div>
        {nextObligation && (
          <p className="mt-3 text-[11.5px] text-[#7C8DB0] flex items-center gap-1.5">
            <Glyph name="obligation" size={13} className="text-[#F2BC68]" /> Next: {nextObligation}
          </p>
        )}
        {executor && <p className="mt-2 text-[10px] text-[#55648A]">{executor}</p>}
      </div>
    </motion.button>
  );
}

// ── Verification Scorecard ────────────────────────────────────────────────────

export function VerificationScorecard({ checks, title = "Release eligibility" }: {
  checks: { name: string; passed: boolean; detail: string }[];
  title?: string;
}) {
  return (
    <Panel title={title} glyph="verification" flush>
      <div className="p-4 flex flex-col gap-2">
        {checks.length === 0 && <p className="text-[12.5px] text-[#55648A]">Run an eligibility evaluation to populate this scorecard.</p>}
        {checks.map((c, i) => (
          <motion.div
            key={c.name}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: i * 0.05 }}
            className="flex items-start gap-3 px-3 py-2.5 rounded-[10px] bg-[rgba(8,11,22,0.5)] border border-[rgba(124,141,176,0.1)]"
          >
            <span className={`mt-0.5 ${c.passed ? "text-[#35C995]" : "text-[#FF647C]"}`}>
              <Glyph name={c.passed ? "check" : "close"} size={14} strokeWidth={2.2} />
            </span>
            <div className="min-w-0">
              <p className="text-[12.5px] font-medium text-[#F2F6FF] mono">{c.name}</p>
              <p className="text-[11.5px] text-[#7C8DB0]">{c.detail}</p>
            </div>
          </motion.div>
        ))}
      </div>
    </Panel>
  );
}

// ── Proof Constellation ───────────────────────────────────────────────────────

export interface ConstellationItem {
  id: string; kind: string; title: string; status: string; contentHash: string; issuerOrgId: string; requirementKey: string;
}

export function ProofConstellation({ items, onSelect }: { items: ConstellationItem[]; onSelect?: (id: string) => void }) {
  if (items.length === 0) return <p className="text-[12.5px] text-[#55648A] py-6 text-center">No evidence anchored yet.</p>;
  const cx = 240, cy = 130;
  return (
    <svg viewBox="0 0 480 260" className="w-full" role="img" aria-label="Proof constellation">
      <circle cx={cx} cy={cy} r="26" fill="rgba(16,23,42,0.9)" stroke="#45E4FF" strokeWidth="1.4" />
      <text x={cx} y={cy - 2} fontSize="9.5" textAnchor="middle" fill="#F2F6FF" fontFamily="var(--font-body)" fontWeight="600">OBLIGATION</text>
      <text x={cx} y={cy + 9} fontSize="8" textAnchor="middle" fill="#7C8DB0" fontFamily="var(--font-mono)">core</text>
      {items.slice(0, 10).map((e, i) => {
        const angle = (2 * Math.PI * i) / Math.min(10, Math.max(6, items.length)) - Math.PI / 2;
        const r = 86 + (i % 2) * 22;
        const x = cx + Math.cos(angle) * r * 1.55;
        const y = cy + Math.sin(angle) * r;
        const color = e.status === "VERIFIED" ? "#35C995" : e.status === "REJECTED" ? "#FF647C" : e.status === "CHALLENGED" ? "#F3B84F" : "#F2BC68";
        return (
          <g key={e.id} onClick={() => onSelect?.(e.id)} style={{ cursor: onSelect ? "pointer" : "default" }}>
            <line x1={cx} y1={cy} x2={x} y2={y} stroke="rgba(124,141,176,0.35)" strokeWidth="1" className={e.status === "SUBMITTED" ? "flow-line" : ""} />
            <circle cx={x} cy={y} r="5.5" fill="rgba(8,11,22,1)" stroke={color} strokeWidth="1.6" />
            <circle cx={x} cy={y} r="2" fill={color} />
            <text x={x} y={y - 10} fontSize="8.2" textAnchor="middle" fill={color} fontFamily="var(--font-body)">{e.kind}</text>
            <text x={x} y={y + 16} fontSize="7.2" textAnchor="middle" fill="#55648A" fontFamily="var(--font-mono)">{e.requirementKey.length > 14 ? `${e.requirementKey.slice(0, 13)}…` : e.requirementKey}</text>
          </g>
        );
      })}
    </svg>
  );
}
