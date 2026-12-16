// Money is always carried as decimal digit strings in MINOR UNITS.
// XLM minor unit = stroop (1 XLM = 10_000_000 stroops). All arithmetic uses BigInt.
// This module is shared between client and server — never import server-only code here.

import { z } from "zod";

export const MINOR_UNIT_DIGITS: Record<string, number> = {
  XLM: 7,
  USDC: 7, // Stellar USDC uses 7 decimals (asset issuer dependent; enforced at adapter level)
};

export const MinorAmount = z.string().regex(/^\d+$/, "Amount must be a decimal digit string");

export function decimalsFor(assetCode: string): number {
  return MINOR_UNIT_DIGITS[assetCode.toUpperCase()] ?? 7;
}

export function toMinor(major: string | number, assetCode = "XLM"): string {
  const d = decimalsFor(assetCode);
  const s = String(major).trim();
  // Strict format: optional sign-less digits with AT MOST one decimal point.
  if (!/^(\d+)(\.\d*)?$/.test(s)) {
    throw new Error(`Invalid amount: ${major}`);
  }
  const [whole, frac = ""] = s.split(".");
  if ((frac ?? "").length > d) {
    // Refuse silent truncation — precision loss in money is never acceptable.
    throw new Error(`Amount has more precision than ${assetCode} supports (max ${d} decimals): ${major}`);
  }
  const fracPadded = ((frac ?? "") + "0".repeat(d)).slice(0, d);
  const normalized = `${whole || "0"}${fracPadded}`.replace(/^0+(?=\d)/, "");
  return normalized;
}

export function fromMinor(minor: string, assetCode = "XLM"): string {
  MinorAmount.parse(minor);
  const d = decimalsFor(assetCode);
  if (minor === "0") return "0";
  const padded = minor.padStart(d + 1, "0");
  const whole = padded.slice(0, padded.length - d);
  const frac = padded.slice(padded.length - d).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

export function formatMinor(minor: string, assetCode = "XLM"): string {
  const major = fromMinor(minor, assetCode);
  const [w, f] = major.split(".");
  const grouped = w.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return f ? `${grouped}.${f}` : grouped;
}

export function addMinor(a: string, b: string): string {
  return (BigInt(a) + BigInt(b)).toString();
}

export function subMinor(a: string, b: string): string {
  const r = BigInt(a) - BigInt(b);
  if (r < 0n) throw new Error("Negative amount result");
  return r.toString();
}

export function mulBpsMinor(a: string, bps: number): string {
  // Half-up at exactly .5 minor unit (amounts/bps are non-negative here).
  return ((BigInt(a) * BigInt(bps) + 5000n) / 10000n).toString();
}

export function cmpMinor(a: string, b: string): -1 | 0 | 1 {
  const x = BigInt(a), y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function sumMinor(values: string[]): string {
  return values.reduce((acc, v) => addMinor(acc, v), "0");
}
