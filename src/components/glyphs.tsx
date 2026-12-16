// PACTERRA glyph family — original stroke-based iconography for the Orbital
// Atlas design language. Every domain concept gets a bespoke 24×24 glyph built
// from geometric primitives: orbital arcs, node connections and instrument
// marks. Not a generic icon library — these paths are designed for PACTERRA.

import React from "react";

export type GlyphName =
  | "agreement" | "obligation" | "evidence" | "verification" | "settlement"
  | "escrow" | "treasury" | "agent" | "organization" | "counterparty"
  | "dispute" | "liquidity" | "crosschain" | "authorization" | "audit"
  | "network" | "procurement" | "quote" | "order" | "intelligence"
  | "integration" | "orbit" | "core" | "proof" | "pulse" | "compass"
  | "shield" | "lock" | "arrow-right" | "arrow-left" | "plus" | "check"
  | "close" | "warning" | "external" | "command" | "search" | "bell";

const P: Record<GlyphName, React.ReactNode> = {
  // Agreement — two interlocked parties joined by a settlement ring
  agreement: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="8.5" cy="12" r="2.4" />
      <circle cx="15.5" cy="12" r="2.4" />
      <path d="M10.9 12h2.2" />
    </>
  ),
  // Obligation — node with dependency inbound arcs
  obligation: (
    <>
      <circle cx="12" cy="14" r="3.5" />
      <path d="M5 4.5c2.5 0 4 2 4 4" />
      <path d="M19 4.5c-2.5 0-4 2-4 4" />
      <path d="M12 4v6" />
    </>
  ),
  // Evidence — document with integrity hash ticks
  evidence: (
    <>
      <path d="M7 3.5h7l4 4v13H7z" />
      <path d="M14 3.5V8h4" />
      <path d="M10 12h4M10 15.5h6" />
    </>
  ),
  // Verification — instrument scope confirming a node
  verification: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M8.8 11.2l1.7 1.7 3.4-3.6" />
      <path d="M16 16l4 4" />
    </>
  ),
  // Settlement — light travelling along a transaction path
  settlement: (
    <>
      <path d="M3 12h5" /><path d="M16 12h5" />
      <circle cx="12" cy="12" r="3.2" />
      <path d="M8 12c0-1.8 1.4-3.2 4-3.2M16 12c0 1.8-1.4 3.2-4 3.2" />
    </>
  ),
  // Escrow — vault lock in orbital housing
  escrow: (
    <>
      <circle cx="12" cy="12" r="8" />
      <rect x="9" y="9" width="6" height="6" rx="1" />
      <path d="M10.5 9V7.8a1.5 1.5 0 0 1 3 0V9" />
    </>
  ),
  // Treasury — reservoir levels
  treasury: (
    <>
      <path d="M4 5h16" />
      <path d="M6 5v9.5A5.5 5.5 0 0 0 11.5 20h1A5.5 5.5 0 0 0 18 14.5V5" />
      <path d="M9 11h6" />
    </>
  ),
  // Agent — autonomous node with directional senses
  agent: (
    <>
      <circle cx="12" cy="12" r="3.4" />
      <circle cx="12" cy="12" r="8" strokeDasharray="2.5 3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4" />
    </>
  ),
  // Organization — structured triangle of members
  organization: (
    <>
      <circle cx="12" cy="6.5" r="2.4" />
      <circle cx="6.5" cy="16.5" r="2.4" />
      <circle cx="17.5" cy="16.5" r="2.4" />
      <path d="M10.8 8.4l-3 5.8M13.2 8.4l3 5.8M8.9 16.5h6.2" />
    </>
  ),
  // Counterparty — mirrored nodes
  counterparty: (
    <>
      <circle cx="6" cy="12" r="2.8" />
      <circle cx="18" cy="12" r="2.8" />
      <path d="M8.8 12h6.4" strokeDasharray="2 2.5" />
    </>
  ),
  // Dispute — separation in the transaction path
  dispute: (
    <>
      <path d="M3 12h5.5" />
      <path d="M15.5 12H21" />
      <path d="M8.5 12c1.4-2.6 3-2.6 3.5 0s2.1 2.6 3.5 0" />
      <path d="M12 5.5v2M12 16.5v2" />
    </>
  ),
  // Liquidity — flow depth gauge
  liquidity: (
    <>
      <path d="M6 20c0-4 2.4-6 6-8.5S18 7 18 4" strokeDasharray="0" />
      <path d="M6 20c6 0 12-4.5 12-16" opacity=".55" />
      <circle cx="6" cy="20" r="1.6" />
    </>
  ),
  // Crosschain — dual rails crossing
  crosschain: (
    <>
      <path d="M4 8h16M4 16h16" />
      <path d="M8 8c4 0 4 8 8 8" />
      <circle cx="4" cy="8" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="20" cy="16" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  // Authorization — key ring instrument
  authorization: (
    <>
      <circle cx="9" cy="10" r="4.5" />
      <path d="M12.3 13.3L19 20M16 17l2.5-2.5" />
    </>
  ),
  // Audit — chained ledger blocks
  audit: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.4" />
      <rect x="13" y="13" width="7" height="7" rx="1.4" />
      <path d="M11 7.5h4.5A1.5 1.5 0 0 1 17 9v4M13 16.5H8.5A1.5 1.5 0 0 1 7 15v-4" />
    </>
  ),
  // Network — constellation mesh
  network: (
    <>
      <circle cx="5.5" cy="6" r="1.8" /><circle cx="18.5" cy="5.5" r="1.8" />
      <circle cx="12" cy="12" r="2.2" /><circle cx="5" cy="18" r="1.8" /><circle cx="19" cy="18" r="1.8" />
      <path d="M7 7.2l3.3 3.3M17 6.8l-3.4 3.5M6.6 16.5L10.6 13M17.5 16.5L13.6 13" />
    </>
  ),
  // Procurement — sourcing funnel
  procurement: (
    <>
      <path d="M4 5h16l-6.5 8v6l-3 1.5V13z" />
    </>
  ),
  // Quote — comparative document
  quote: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 9.5h8M8 13h5" />
      <path d="M14.5 16.5H16" />
    </>
  ),
  // Order — bound contract stack
  order: (
    <>
      <path d="M6 4h12v16l-3-2-3 2-3-2-3 2z" />
      <path d="M9 9h6M9 12.5h4" />
    </>
  ),
  // Intelligence — orbital telemetry
  intelligence: (
    <>
      <path d="M4 19V9M9.3 19V5M14.6 19v-8M20 19v-5" />
      <circle cx="14.6" cy="8" r="1.4" />
    </>
  ),
  // Integration — adapter couplings
  integration: (
    <>
      <path d="M4 12h4M16 12h4" />
      <path d="M8 8.5h3.5v7H8zM12.5 8.5H16v7h-3.5z" />
    </>
  ),
  // Orbit — elliptical path with satellite
  orbit: (
    <>
      <ellipse cx="12" cy="12" rx="9" ry="4.2" transform="rotate(-18 12 12)" />
      <circle cx="12" cy="12" r="2.6" />
      <circle cx="19.5" cy="8.5" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  // Core — settlement core
  core: (
    <>
      <circle cx="12" cy="12" r="3" />
      <circle cx="12" cy="12" r="6.5" strokeDasharray="1.5 3" />
      <circle cx="12" cy="12" r="9.5" opacity=".4" />
    </>
  ),
  // Proof — bundle constellation
  proof: (
    <>
      <circle cx="7" cy="7" r="1.7" /><circle cx="16.5" cy="5.5" r="1.7" />
      <circle cx="12" cy="13" r="2" /><circle cx="6" cy="17.5" r="1.7" /><circle cx="17.5" cy="16.5" r="1.7" />
      <path d="M8.3 8l2.6 3.6M15.3 6.8L13 11.4M10.5 14.4l-3 2.2M13.8 14.4l2.3 1.6" />
    </>
  ),
  // Pulse — settlement pulse strip
  pulse: (
    <>
      <path d="M3 12h3.5l2-5 3 10 2.5-7 1.8 4H21" />
    </>
  ),
  // Compass — command centre
  compass: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M14.8 9.2l-1.7 4.4-4.4 1.7 1.7-4.4z" />
    </>
  ),
  // Shield — security
  shield: (
    <>
      <path d="M12 3.5l7 2.6v5.4c0 4.6-3 7.6-7 9.5-4-1.9-7-4.9-7-9.5V6.1z" />
      <path d="M9.2 11.8l2 2 3.6-3.8" />
    </>
  ),
  // Lock — restricted authority
  lock: (
    <>
      <rect x="5.5" y="10.5" width="13" height="9" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    </>
  ),
  "arrow-right": <path d="M5 12h14M13 6l6 6-6 6" />,
  "arrow-left": <path d="M19 12H5M11 6l-6 6 6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  warning: (
    <>
      <path d="M12 4L2.8 20h18.4z" />
      <path d="M12 10v4.5" /><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M20 14v5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19V6a1.5 1.5 0 0 1 1.5-1.5H10" />
    </>
  ),
  command: (
    <>
      <path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9H9zm0 0h6m-6 0v6m6-6V6.5A2.5 2.5 0 1 1 17.5 9H15zm0 6h2.5a2.5 2.5 0 1 1-2.5 2.5V15zm-6 0H6.5A2.5 2.5 0 1 0 9 17.5V15zm0 0h6" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2.5H4.5z" />
      <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
    </>
  ),
};

const HUE: Partial<Record<GlyphName, string>> = {};

export function Glyph({
  name,
  size = 18,
  className,
  strokeWidth = 1.6,
}: {
  name: GlyphName;
  size?: number;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      data-glyph={name}
    >
      {P[name]}
    </svg>
  );
}

/** Compact PACTERRA brand mark — orbital ring + two parties + settlement core. */
export function PacterraMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-label="PACTERRA mark">
      <defs>
        <linearGradient id="pt-mark-ion" x1="4" y1="28" x2="28" y2="4">
          <stop offset="0%" stopColor="#E88A5C" />
          <stop offset="100%" stopColor="#58D9A0" />
        </linearGradient>
      </defs>
      <ellipse cx="16" cy="16" rx="13" ry="6.5" transform="rotate(-22 16 16)" stroke="url(#pt-mark-ion)" strokeWidth="1.6" />
      <circle cx="16" cy="16" r="4.2" stroke="#F5F2E8" strokeWidth="1.6" />
      <circle cx="16" cy="16" r="1.6" fill="url(#pt-mark-ion)" />
      <circle cx="26.5" cy="10.5" r="2" stroke="#B49BD9" strokeWidth="1.4" />
      <circle cx="5.5" cy="21.5" r="2" stroke="#DCB264" strokeWidth="1.4" />
    </svg>
  );
}

export function PacterraWordmark({ className }: { className?: string }) {
  return (
    <span className={`font-display font-semibold tracking-[0.22em] text-[15px] ${className ?? ""}`}>
      PACTERRA
    </span>
  );
}

export { HUE };
