"use client";

// PACTERRA chart primitives — dependency-free SVG instruments fed by real API
// data. Everything renders tabular numerals and honours reduced motion via CSS.

import React, { useId } from "react";
import { motion } from "framer-motion";
import { formatMinor } from "@/lib/money";

// ── Sparkline — compact trend line with area fill ─────────────────────────────
export function Sparkline({
  points, height = 44, accent = "#E88A5C", label,
}: { points: number[]; height?: number; accent?: string; label?: string }) {
  const gid = useId().replace(/[:]/g, "");
  if (points.length < 2) return <p className="text-[12px] text-[#6E7A62]">Not enough data yet.</p>;
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const span = max - min || 1;
  const W = 240;
  const step = W / (points.length - 1);
  const coords = points.map((p, i) => [i * step, height - 6 - ((p - min) / span) * (height - 12)] as const);
  const path = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = `${path} L ${W} ${height} L 0 ${height} Z`;
  return (
    <figure aria-label={label ?? "trend sparkline"}>
      <svg width="100%" height={height} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" role="img">
        <defs>
          <linearGradient id={`spark-${gid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity="0.35" />
            <stop offset="100%" stopColor={accent} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#spark-${gid})`} />
        <motion.path
          d={path} fill="none" stroke={accent} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"
          initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
        />
        <circle cx={coords[coords.length - 1][0]} cy={coords[coords.length - 1][1]} r="2.6" fill={accent} />
      </svg>
      {label && <figcaption className="sr-only">{label}</figcaption>}
    </figure>
  );
}

// ── Bar series — labelled vertical bars (spend by month, flows by day) ────────
export function BarSeries({
  bars, height = 150, accent = "#58D9A0", valueFormat,
}: {
  bars: { label: string; value: number; accent?: string }[];
  height?: number;
  accent?: string;
  valueFormat?: (v: number) => string;
}) {
  if (bars.length === 0) return <p className="text-[12px] text-[#6E7A62]">No data yet.</p>;
  const max = Math.max(...bars.map((b) => b.value), 1);
  return (
    <div className="flex items-end gap-2" style={{ height }} role="img" aria-label="bar chart">
      {bars.map((b, i) => {
        const h = Math.max(3, Math.round((b.value / max) * (height - 34)));
        const color = b.accent ?? accent;
        return (
          <div key={`${b.label}-${i}`} className="flex-1 flex flex-col items-center gap-1 min-w-0">
            <span className="mono text-[9.5px] text-[#97A18B] tabular truncate max-w-full">
              {valueFormat ? valueFormat(b.value) : b.value > 0 ? b.value.toLocaleString() : "—"}
            </span>
            <motion.div
              className="w-full rounded-t-[4px]"
              style={{ background: `linear-gradient(180deg, ${color}, ${color}55)` }}
              initial={{ height: 0 }}
              animate={{ height: h }}
              transition={{ duration: 0.6, delay: i * 0.03, ease: [0.22, 1, 0.36, 1] }}
            />
            <span className="text-[9.5px] text-[#6E7A62] truncate max-w-full">{b.label}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Donut — composition by share (supplier concentration, asset split) ────────
const DONUT_COLORS = ["#E88A5C", "#58D9A0", "#DCB264", "#B49BD9", "#82AEDC", "#DFA84E", "#62C795"];

export function Donut({
  slices, size = 150, thickness = 22, centerLabel, centerValue,
}: {
  slices: { label: string; value: number }[];
  size?: number;
  thickness?: number;
  centerLabel?: string;
  centerValue?: string;
}) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  let offset = 0;
  if (total <= 0 || slices.length === 0) return <p className="text-[12px] text-[#6E7A62]">No data yet.</p>;
  return (
    <div className="flex items-center gap-5 flex-wrap">
      <svg width={size} height={size} role="img" aria-label="composition donut">
        {slices.map((s, i) => {
          const frac = s.value / total;
          const dash = frac * c;
          const el = (
            <motion.circle
              key={`${s.label}-${i}`}
              cx={size / 2} cy={size / 2} r={r} fill="none"
              stroke={DONUT_COLORS[i % DONUT_COLORS.length]}
              strokeWidth={thickness}
              strokeDasharray={`${dash} ${c - dash}`}
              strokeDashoffset={-offset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: i * 0.08 }}
            />
          );
          offset += dash;
          return el;
        })}
        {centerValue && (
          <text x="50%" y="46%" textAnchor="middle" fontSize="13" fontWeight="600" fill="#F5F2E8" className="tabular">{centerValue}</text>
        )}
        {centerLabel && (
          <text x="50%" y="58%" textAnchor="middle" fontSize="8.5" fill="#97A18B">{centerLabel}</text>
        )}
      </svg>
      <ul className="flex flex-col gap-1.5 text-[12px]">
        {slices.map((s, i) => (
          <li key={`${s.label}-legend-${i}`} className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-[3px]" style={{ background: DONUT_COLORS[i % DONUT_COLORS.length] }} />
            <span className="text-[#C8CCBB] max-w-[180px] truncate">{s.label}</span>
            <span className="text-[#97A18B] tabular ml-auto">{Math.round((s.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Forecast strip — inflow/outflow/net per bucket ────────────────────────────
export function ForecastStrip({
  points,
}: { points: { day: string; inflowMinor: string; outflowMinor: string; netMinor: string }[] }) {
  if (points.length === 0) return <p className="text-[12px] text-[#6E7A62]">No scheduled movement in this horizon.</p>;
  const max = Math.max(...points.map((p) => Math.max(Number(p.inflowMinor), Number(p.outflowMinor))), 1);
  return (
    <div className="flex flex-col gap-2" role="img" aria-label="cash-flow forecast">
      {points.map((p, i) => (
        <div key={p.day} className="grid grid-cols-[64px_1fr_auto] items-center gap-3">
          <span className="mono text-[10.5px] text-[#97A18B]">{p.day.slice(5)}</span>
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <div className="h-2 rounded-full flex-1 bg-[rgba(151,161,139,0.12)]">
                <motion.div
                  className="h-full rounded-full bg-[#58D9A0]"
                  initial={{ width: 0 }}
                  animate={{ width: `${(Number(p.inflowMinor) / max) * 100}%` }}
                  transition={{ duration: 0.5, delay: i * 0.04 }}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="h-2 rounded-full flex-1 bg-[rgba(151,161,139,0.12)]">
                <motion.div
                  className="h-full rounded-full bg-[#E4656F]"
                  initial={{ width: 0 }}
                  animate={{ width: `${(Number(p.outflowMinor) / max) * 100}%` }}
                  transition={{ duration: 0.5, delay: i * 0.04 }}
                />
              </div>
            </div>
          </div>
          <span className={`mono text-[10.5px] tabular ${Number(p.netMinor) >= 0 ? "text-[#58D9A0]" : "text-[#E4656F]"}`}>
            {formatMinor(p.netMinor, "XLM")}
          </span>
        </div>
      ))}
      <p className="text-[10.5px] text-[#6E7A62] mt-1">jade = inflow · coral = outflow · net shown right — derived from scheduled payments and obligations due</p>
    </div>
  );
}
