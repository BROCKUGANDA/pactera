"use client";

// UI primitives — Orbital Atlas design system. Accessible, typed, motion-aware.

import React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Glyph, GlyphName } from "@/components/glyphs";

// ── Button ────────────────────────────────────────────────────────────────────

type ButtonVariant = "primary" | "ghost" | "danger" | "subtle" | "gold";
type ButtonSize = "sm" | "md" | "lg";

export function Button({
  children, variant = "primary", size = "md", glyph, loading, className, type = "button", disabled, onClick,
}: {
  children: React.ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  glyph?: GlyphName;
  loading?: boolean;
  className?: string;
  type?: "button" | "submit";
  disabled?: boolean;
  onClick?: (e: React.MouseEvent) => void;
}) {
  const base =
    "inline-flex items-center justify-center gap-2 font-medium rounded-[10px] transition-all duration-150 disabled:opacity-40 disabled:cursor-not-allowed select-none";
  const sizes: Record<ButtonSize, string> = {
    sm: "text-[12.5px] px-3 py-1.5",
    md: "text-[13.5px] px-4 py-2",
    lg: "text-[14.5px] px-6 py-2.5",
  };
  const variants: Record<ButtonVariant, string> = {
    primary:
      "text-[#08131C] bg-gradient-to-r from-[#45E4FF] to-[#27D7B0] hover:brightness-110 shadow-[0_4px_18px_-6px_rgba(69,228,255,0.55)] active:scale-[0.98]",
    ghost: "text-[#B8C4DE] border border-[rgba(124,141,176,0.22)] hover:text-[#F2F6FF] hover:border-[rgba(69,228,255,0.4)] hover:bg-[rgba(69,228,255,0.05)]",
    danger: "text-[#FF647C] border border-[rgba(255,100,124,0.35)] hover:bg-[rgba(255,100,124,0.1)]",
    subtle: "text-[#B8C4DE] bg-[rgba(23,35,59,0.6)] hover:bg-[rgba(38,52,75,0.8)] hover:text-[#F2F6FF]",
    gold: "text-[#1A1206] bg-gradient-to-r from-[#F2BC68] to-[#F3B84F] hover:brightness-105 active:scale-[0.98]",
  };
  return (
    <button type={type} disabled={disabled || loading} onClick={onClick} className={`${base} ${sizes[size]} ${variants[variant]} ${className ?? ""}`}>
      {loading ? (
        <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
      ) : glyph ? (
        <Glyph name={glyph} size={15} />
      ) : null}
      {children}
    </button>
  );
}

// ── Panel / Section ───────────────────────────────────────────────────────────

export function Panel({
  title, subtitle, glyph, actions, children, className, flush,
}: {
  title?: string;
  subtitle?: string;
  glyph?: GlyphName;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section className={`panel panel-glow ${className ?? ""}`}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[rgba(124,141,176,0.12)]">
          <div className="flex items-center gap-3 min-w-0">
            {glyph && (
              <span className="text-[#45E4FF]">
                <Glyph name={glyph} size={17} />
              </span>
            )}
            <div className="min-w-0">
              {title && <h2 className="font-display text-[14px] font-semibold tracking-wide text-[#F2F6FF] truncate">{title}</h2>}
              {subtitle && <p className="text-[12px] text-[#7C8DB0] truncate">{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </header>
      )}
      <div className={flush ? "" : "p-5"}>{children}</div>
    </section>
  );
}

// ── State chip ────────────────────────────────────────────────────────────────

const STATE_CHIP: Record<string, string> = {
  RELEASED: "chip chip-released chip-dot",
  COMPLETED: "chip chip-released chip-dot",
  VERIFIED: "chip chip-verified chip-dot",
  CONFIRMED: "chip chip-released chip-dot",
  FUNDED: "chip chip-verified chip-dot",
  ACTIVE: "chip chip-ready chip-dot",
  READY: "chip chip-ready chip-dot",
  PENDING: "chip chip-muted",
  AUTHORIZED: "chip chip-progress chip-dot",
  SUBMITTED: "chip chip-progress chip-dot",
  IN_REVIEW: "chip chip-progress chip-dot",
  EVIDENCE_SUBMITTED: "chip chip-progress chip-dot",
  IN_PROGRESS: "chip chip-progress chip-dot",
  SETTLING: "chip chip-progress chip-dot",
  PENDING_ACCEPTANCE: "chip chip-progress chip-dot",
  DISPUTED: "chip chip-dispute chip-dot",
  OPEN: "chip chip-dispute chip-dot",
  FAILED: "chip chip-dispute chip-dot",
  REJECTED: "chip chip-dispute chip-dot",
  CHALLENGED: "chip chip-dispute chip-dot",
  ON_HOLD: "chip chip-hold chip-dot",
  BLOCKED: "chip chip-hold",
  CANCELLED: "chip chip-muted",
  EXPIRED: "chip chip-muted",
  DRAFT: "chip chip-neutral",
  SUSPENDED: "chip chip-hold",
  REVOKED: "chip chip-dispute chip-dot",
  UNDER_REVIEW: "chip chip-hold chip-dot",
};

export function StateChip({ state, pulse }: { state: string; pulse?: boolean }) {
  const cls = STATE_CHIP[state] ?? "chip chip-neutral";
  return <span className={`${cls} ${pulse ? "pulse-amber" : ""}`}>{state.replace(/_/g, " ")}</span>;
}

// ── Field ─────────────────────────────────────────────────────────────────────

export function Field({
  label, error, children, hint,
}: {
  label: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="field-label">{label}</label>
      {children}
      {hint && !error && <p className="mt-1 text-[11.5px] text-[#55648A]">{hint}</p>}
      {error && <p className="mt-1 text-[11.5px] text-[#FF647C]">{error}</p>}
    </div>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`field ${props.className ?? ""}`} />;
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`field ${props.className ?? ""}`} rows={props.rows ?? 3} />;
}

export function Select({
  options, ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { options: { value: string; label: string }[] }) {
  return (
    <select {...props} className={`field appearance-none ${props.className ?? ""}`}>
      {options.map((o) => (
        <option key={o.value} value={o.value} className="bg-[#10172A]">
          {o.label}
        </option>
      ))}
    </select>
  );
}

// ── Stat ──────────────────────────────────────────────────────────────────────

export function Stat({
  label, value, unit, glyph, detail, accent = "ion",
}: {
  label: string;
  value: string;
  unit?: string;
  glyph?: GlyphName;
  detail?: string;
  accent?: "ion" | "plasma" | "solar" | "nebula" | "danger";
}) {
  const accents = {
    ion: "text-[#45E4FF]",
    plasma: "text-[#27D7B0]",
    solar: "text-[#F2BC68]",
    nebula: "text-[#9B83FF]",
    danger: "text-[#FF647C]",
  };
  return (
    <div className="panel px-4 py-3.5 flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-[0.08em] uppercase text-[#7C8DB0]">{label}</span>
        {glyph && <span className={accents[accent]}><Glyph name={glyph} size={15} /></span>}
      </div>
      <div className={`font-display text-[22px] font-semibold tabular ${accents[accent]}`}>
        {value}
        {unit && <span className="text-[12px] font-medium text-[#7C8DB0] ml-1">{unit}</span>}
      </div>
      {detail && <p className="text-[11.5px] text-[#55648A] leading-snug">{detail}</p>}
    </div>
  );
}

// ── Empty / Loading / Error states ────────────────────────────────────────────

export function EmptyState({ glyph = "orbit", title, detail, action }: { glyph?: GlyphName; title: string; detail?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center gap-3">
      <span className="text-[#55648A]"><Glyph name={glyph} size={40} strokeWidth={1.2} /></span>
      <div>
        <p className="font-display text-[15px] font-semibold text-[#B8C4DE]">{title}</p>
        {detail && <p className="text-[12.5px] text-[#55648A] mt-1 max-w-sm">{detail}</p>}
      </div>
      {action}
    </div>
  );
}

export function Skeleton({ h = 60 }: { h?: number }) {
  return <div className="skeleton" style={{ height: h }} />;
}

export function ErrorNote({ message, detail }: { message: string; detail?: string }) {
  return (
    <div className="rounded-[10px] border border-[rgba(255,100,124,0.3)] bg-[rgba(255,100,124,0.06)] px-4 py-3 text-[12.5px] text-[#FF9DA9]">
      <span className="font-semibold">{message}</span>
      {detail && <p className="mt-1 text-[#FF647C]">{detail}</p>}
    </div>
  );
}

export function OkNote({ message }: { message: string }) {
  return (
    <div className="rounded-[10px] border border-[rgba(53,201,149,0.3)] bg-[rgba(53,201,149,0.06)] px-4 py-3 text-[12.5px] text-[#7FDFC1]">
      {message}
    </div>
  );
}

// ── Mono identity (addresses, hashes) ─────────────────────────────────────────

export function MonoId({ value, display }: { value: string; display?: number }) {
  const n = display ?? 8;
  if (!value) return <span className="text-[#55648A]">—</span>;
  const short = value.length <= n * 2 ? value : `${value.slice(0, n)}…${value.slice(-n)}`;
  return <code className="mono text-[11.5px] text-[#68A9FF]">{short}</code>;
}

// ── Progress ──────────────────────────────────────────────────────────────────

export function Progress({ value, accent = "ion", height = 6 }: { value: number; accent?: "ion" | "plasma" | "solar"; height?: number }) {
  const colors = {
    ion: "from-[#45E4FF] to-[#27D7B0]",
    plasma: "from-[#27D7B0] to-[#35C995]",
    solar: "from-[#F2BC68] to-[#F3B84F]",
  };
  return (
    <div className="tick-scale rounded-full overflow-hidden" style={{ height }}>
      <motion.div
        className={`h-full rounded-full bg-gradient-to-r ${colors[accent]}`}
        initial={{ width: 0 }}
        animate={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
      />
    </div>
  );
}

// ── Dialog (Radix) ────────────────────────────────────────────────────────────

import * as DialogPrimitive from "@radix-ui/react-dialog";

export function Dialog({
  open, onOpenChange, title, description, children, wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <DialogPrimitive.Portal forceMount>
            <DialogPrimitive.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-50 bg-[rgba(4,6,12,0.75)] backdrop-blur-sm"
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
              />
            </DialogPrimitive.Overlay>
            <DialogPrimitive.Content asChild forceMount>
              <motion.div
                className={`fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[min(94vw,${wide ? "760px" : "520px"})] max-h-[88vh] overflow-y-auto panel panel-glow p-6`}
                initial={{ opacity: 0, scale: 0.96, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: 4 }}
                transition={{ type: "spring", stiffness: 380, damping: 30 }}
              >
                <div className="flex items-start justify-between gap-4 mb-4">
                  <div>
                    <DialogPrimitive.Title className="font-display text-[17px] font-semibold text-[#F2F6FF]">{title}</DialogPrimitive.Title>
                    {description && <DialogPrimitive.Description className="text-[12.5px] text-[#7C8DB0] mt-1">{description}</DialogPrimitive.Description>}
                  </div>
                  <DialogPrimitive.Close asChild>
                    <button className="text-[#7C8DB0] hover:text-[#F2F6FF] transition-colors" aria-label="Close">
                      <Glyph name="close" size={17} />
                    </button>
                  </DialogPrimitive.Close>
                </div>
                {children}
              </motion.div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </DialogPrimitive.Root>
  );
}

// ── Toast ─────────────────────────────────────────────────────────────────────

export type ToastData = { id: string; kind: "ok" | "err" | "info"; message: string; detail?: string };

export function ToastStack({ toasts, onDismiss }: { toasts: ToastData[]; onDismiss: (id: string) => void }) {
  return (
    <div className="fixed bottom-5 right-5 z-[60] flex flex-col gap-2 w-[min(92vw,420px)]">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 40 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className={`panel px-4 py-3 cursor-pointer border-l-2 ${
              t.kind === "ok" ? "border-l-[#35C995]" : t.kind === "err" ? "border-l-[#FF647C]" : "border-l-[#68A9FF]"
            }`}
            onClick={() => onDismiss(t.id)}
          >
            <p className="text-[13px] font-medium text-[#F2F6FF]">{t.message}</p>
            {t.detail && <p className="text-[12px] text-[#7C8DB0] mt-0.5 whitespace-pre-wrap">{t.detail}</p>}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

// ── Page header ───────────────────────────────────────────────────────────────

export function PageHeader({
  glyph, title, subtitle, actions, breadcrumb,
}: {
  glyph?: GlyphName;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  breadcrumb?: string;
}) {
  return (
    <motion.header
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
      className="flex flex-wrap items-end justify-between gap-4 mb-6"
    >
      <div className="flex items-center gap-4">
        {glyph && (
          <span className="w-11 h-11 rounded-xl panel flex items-center justify-center text-[#45E4FF]">
            <Glyph name={glyph} size={22} />
          </span>
        )}
        <div>
          {breadcrumb && <p className="text-[11px] tracking-[0.14em] uppercase text-[#55648A] mb-0.5">{breadcrumb}</p>}
          <h1 className="font-display text-[22px] font-semibold text-[#F2F6FF] leading-tight">{title}</h1>
          {subtitle && <p className="text-[13px] text-[#7C8DB0] mt-0.5">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </motion.header>
  );
}

// ── Motion presets ────────────────────────────────────────────────────────────

export const stagger = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.05 } },
};

export const riseItem = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.3, ease: [0.22, 1, 0.36, 1] as const } },
};

export function Rise({ children, className, i = 0 }: { children: React.ReactNode; className?: string; i?: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.32, delay: i * 0.045, ease: [0.22, 1, 0.36, 1] }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export { motion, AnimatePresence };
