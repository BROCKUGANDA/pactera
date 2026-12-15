"use client";

// PACTERRA instrument bits — small reusable interaction primitives for the
// TERRA FLUX interface. All pure client components, zero new dependencies.

import React, { useEffect, useRef, useState } from "react";
import { Glyph } from "@/components/glyphs";
import { motion } from "framer-motion";

// ── Keyboard key ──────────────────────────────────────────────────────────────
export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="mono text-[10px] text-[#97A18B] border border-[rgba(151,161,139,0.25)] rounded-[5px] px-1.5 py-0.5 bg-[rgba(11,14,9,0.6)]">
      {children}
    </kbd>
  );
}

// ── Copy-to-clipboard with confirmation flash ────────────────────────────────
export function CopyButton({ value, label, className }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      aria-label={label ?? "Copy to clipboard"}
      className={`inline-flex items-center gap-1 text-[11px] text-[#97A18B] hover:text-[#F5F2E8] transition-colors ${className ?? ""}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1400);
        } catch {
          // clipboard unavailable (permissions) — fall back to silent no-op
        }
      }}
    >
      <Glyph name={copied ? "check" : "close"} size={12} className={copied ? "text-[#62C795]" : ""} strokeWidth={2} />
      {copied ? "copied" : label ?? "copy"}
    </button>
  );
}

// ── Countdown chip — days/hours to a deadline, urgency-coloured ──────────────
export function Countdown({ to, label }: { to: string | null | undefined; label?: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  if (!to) return <span className="text-[11.5px] text-[#6E7A62]">no deadline</span>;
  const target = new Date(to).getTime();
  if (now === null) return <span className="text-[11.5px] text-[#6E7A62]">…</span>;
  const diff = target - now;
  if (diff <= 0) return <span className="chip chip-dispute">{label ?? "closed"}</span>;
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  const urgent = days <= 2;
  const soon = days <= 7;
  return (
    <span className={`chip ${urgent ? "chip-dispute" : soon ? "chip-hold" : "chip-muted"}`}>
      {days > 0 ? `${days}d ${hours}h left` : `${hours}h left`}
    </span>
  );
}

// ── Score ring — 0..100 metric inside a circular gauge ────────────────────────
export function ScoreRing({ value, size = 56, label, accent = "#E88A5C" }: { value: number; size?: number; label?: string; accent?: string }) {
  const clamped = Math.max(0, Math.min(100, value));
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="flex flex-col items-center gap-1" aria-label={`${label ?? "score"}: ${clamped} of 100`}>
      <svg width={size} height={size} role="img">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(151,161,139,0.18)" strokeWidth="5" />
        <motion.circle
          cx={size / 2} cy={size / 2} r={r} fill="none" stroke={accent} strokeWidth="5" strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c - (c * clamped) / 100 }}
          transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
        <text x="50%" y="50%" dy="4" textAnchor="middle" fontSize={size / 4} fontWeight="600" fill="#F5F2E8" className="tabular">
          {Math.round(clamped)}
        </text>
      </svg>
      {label && <span className="text-[10.5px] text-[#97A18B] uppercase tracking-[0.08em]">{label}</span>}
    </div>
  );
}

// ── Meter bar — budget utilisation with threshold marks ───────────────────────
export function MeterBar({ used, limit, height = 8 }: { used: number; limit: number; height?: number }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const color = pct >= 100 ? "#E4656F" : pct >= 80 ? "#DFA84E" : "#58D9A0";
  return (
    <div>
      <div className="tick-scale rounded-full overflow-hidden" style={{ height }}>
        <motion.div
          className="h-full rounded-full"
          style={{ background: `linear-gradient(90deg, ${color}CC, ${color})` }}
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
        />
      </div>
      <div className="flex justify-between mt-1 text-[10.5px] text-[#6E7A62] tabular">
        <span>{pct}% used</span>
        <span>{pct >= 100 ? "limit reached" : "within limit"}</span>
      </div>
    </div>
  );
}

// ── Live pulse dot — SSE connection indicator ────────────────────────────────
export function LiveDot({ live }: { live: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-[#97A18B]">
      <span
        className={`w-1.5 h-1.5 rounded-full ${live ? "bg-[#58D9A0] shadow-[0_0_8px_#58D9A0]" : "bg-[#6E7A62]"}`}
        style={live ? { animation: "pulse-amber 2.2s infinite" } : undefined}
      />
      {live ? "live" : "connecting…"}
    </span>
  );
}

// ── Relative time helper ─────────────────────────────────────────────────────
export function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}
