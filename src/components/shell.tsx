"use client";

// PACTERRA application shell — collapsible nav rail, contextual header with
// organization switcher, command palette (⌘K), toast stack.
// Predictable navigation: critical financial controls live in pages, never
// inside decorative 3D.

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { Glyph, PacterraMark, PacterraWordmark, GlyphName } from "@/components/glyphs";
import { ToastStack, ToastData } from "@/components/ui";
import { useShell } from "@/lib/stores";
import { motion, AnimatePresence } from "framer-motion";
import { create } from "zustand";

// Toast bus shared across pages
interface ToastStore {
  toasts: ToastData[];
  push: (t: Omit<ToastData, "id">) => void;
  dismiss: (id: string) => void;
}
export const useToasts = create<ToastStore>((set) => ({
  toasts: [],
  push: (t) => set((s) => ({ toasts: [...s.toasts, { ...t, id: Math.random().toString(36).slice(2) }] })),
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export function toast(kind: ToastData["kind"], message: string, detail?: string) {
  useToasts.getState().push({ kind, message, detail });
  setTimeout(() => {
    useToasts.setState((s) => ({ toasts: s.toasts.slice(1) }));
  }, 6000);
}

const NAV: { href: string; label: string; glyph: GlyphName; group: string }[] = [
  { href: "/command", label: "Command Centre", glyph: "compass", group: "Operate" },
  { href: "/commerce", label: "Commerce", glyph: "procurement", group: "Operate" },
  { href: "/agreements", label: "Agreements", glyph: "agreement", group: "Operate" },
  { href: "/proof", label: "Proof Network", glyph: "proof", group: "Operate" },
  { href: "/settlement", label: "Settlement", glyph: "escrow", group: "Operate" },
  { href: "/agents", label: "AgentOS", glyph: "agent", group: "Autonomy" },
  { href: "/treasury", label: "Treasury", glyph: "treasury", group: "Capital" },
  { href: "/intelligence", label: "Intelligence", glyph: "intelligence", group: "Capital" },
  { href: "/network", label: "Network", glyph: "network", group: "Extend" },
  { href: "/organization", label: "Organization", glyph: "organization", group: "Extend" },
];

interface Me {
  user: { name: string; email: string; avatarHue: number } | null;
  activeOrg: { id: string; name: string; kind: string; publicKey: string; hasTreasury: boolean } | null;
  memberships: { orgId: string; role: string; orgName: string; orgKind: string }[];
  role: string;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { navCollapsed, toggleNav, paletteOpen, setPaletteOpen } = useShell();
  const { data: me } = useQuery<Me>({ queryKey: ["me"], queryFn: () => api.get<Me>("/api/v1/me") });

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(!paletteOpen);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [paletteOpen, setPaletteOpen]);

  const switchOrg = async (orgId: string) => {
    await api.post("/api/v1/auth/switch-org", { orgId });
    queryClient.invalidateQueries();
    router.refresh();
  };

  const signOut = async () => {
    await api.post("/api/v1/auth/signout");
    router.push("/signin");
    router.refresh();
  };

  const groups = [...new Set(NAV.map((n) => n.group))];

  return (
    <div className="flex min-h-screen">
      {/* Nav rail */}
      <nav
        className={`fixed lg:sticky top-0 h-screen z-40 flex flex-col border-r border-[rgba(124,141,176,0.12)] bg-[rgba(8,11,22,0.92)] backdrop-blur-md transition-all duration-200 ${
          navCollapsed ? "w-[68px]" : "w-[232px]"
        } max-lg:hidden`}
      >
        <div className="flex items-center gap-2.5 px-4 h-16 border-b border-[rgba(124,141,176,0.12)]">
          <PacterraMark size={30} />
          {!navCollapsed && <PacterraWordmark />}
        </div>
        <div className="flex-1 overflow-y-auto py-3 px-2.5 flex flex-col gap-4">
          {groups.map((g) => (
            <div key={g}>
              {!navCollapsed && <p className="px-2.5 mb-1.5 text-[10px] font-semibold tracking-[0.14em] uppercase text-[#55648A]">{g}</p>}
              <div className="flex flex-col gap-0.5">
                {NAV.filter((n) => n.group === g).map((n) => {
                  const active = pathname === n.href || pathname.startsWith(n.href + "/");
                  return (
                    <Link key={n.href} href={n.href} className={`nav-item ${active ? "active" : ""}`} title={n.label}>
                      <Glyph name={n.glyph} size={17} />
                      {!navCollapsed && <span>{n.label}</span>}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="p-2.5 border-t border-[rgba(124,141,176,0.12)] flex flex-col gap-1">
          <button onClick={toggleNav} className="nav-item w-full" title="Toggle navigation">
            <Glyph name={navCollapsed ? "arrow-right" : "arrow-left"} size={16} />
            {!navCollapsed && <span>Collapse</span>}
          </button>
          {!navCollapsed && me?.user && (
            <button onClick={signOut} className="nav-item w-full" title="Sign out">
              <Glyph name="lock" size={16} />
              <span className="truncate">Sign out {me.user.name.split(" ")[0]}</span>
            </button>
          )}
        </div>
      </nav>

      {/* Main column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 flex items-center gap-3 px-5 border-b border-[rgba(124,141,176,0.12)] bg-[rgba(8,11,22,0.85)] backdrop-blur-md">
          <Link href="/" className="lg:hidden"><PacterraMark size={24} /></Link>
          <button onClick={() => setPaletteOpen(true)} className="flex items-center gap-2 text-[12px] text-[#55648A] hover:text-[#B8C4DE] transition-colors panel px-3 py-1.5">
            <Glyph name="search" size={14} />
            <span>Search or jump…</span>
            <kbd className="mono text-[10px] text-[#55648A] border border-[rgba(124,141,176,0.2)] rounded px-1.5 py-0.5">⌘K</kbd>
          </button>
          <div className="flex-1" />
          {me?.activeOrg && (
            <div className="flex items-center gap-2">
              <span className="chip chip-neutral">{me.role}</span>
              <div className="flex items-center gap-2">
                {me.memberships.length > 1 ? (
                  <select
                    className="field !py-1.5 !text-[12.5px] max-w-[180px]"
                    value={me.activeOrg.id}
                    onChange={(e) => switchOrg(e.target.value)}
                    aria-label="Active organization"
                  >
                    {me.memberships.map((m) => (
                      <option key={m.orgId} value={m.orgId} className="bg-[#10172A]">
                        {m.orgName}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-[13px] font-medium text-[#F2F6FF] max-w-[200px] truncate">{me.activeOrg.name}</span>
                )}
              </div>
            </div>
          )}
        </header>
        <main className="flex-1 px-5 lg:px-8 py-6 max-w-[1440px] w-full mx-auto">{children}</main>
        <footer className="px-5 lg:px-8 py-3 border-t border-[rgba(124,141,176,0.08)] text-[10.5px] text-[#55648A] flex flex-wrap gap-3 justify-between">
          <span>PACTERRA · Stellar {process.env.NEXT_PUBLIC_NETWORK ?? "testnet"} · settlement fee disclosed before every irreversible transaction</span>
          <a href="/api/v1/public/health" className="hover:text-[#68A9FF]" target="_blank">system status</a>
        </footer>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <MobileNav />
      <ToastHost />
    </div>
  );
}

function ToastHost() {
  const { toasts, dismiss } = useToasts();
  return <ToastStack toasts={toasts} onDismiss={dismiss} />;
}

// Command palette — jump to any module or action
function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const items = NAV.map((n) => ({ label: n.label, hint: n.group, href: n.href }));
  const filtered = items.filter((i) => i.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[70] bg-[rgba(4,6,12,0.7)] backdrop-blur-sm flex items-start justify-center pt-[14vh]"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          onClick={() => onOpenChange(false)}
        >
          <motion.div
            className="panel panel-glow w-[min(92vw,560px)] overflow-hidden"
            initial={{ scale: 0.96, y: -8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.97 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 px-4 py-3 border-b border-[rgba(124,141,176,0.12)]">
              <Glyph name="command" size={16} className="text-[#45E4FF]" />
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Jump to module…"
                className="flex-1 bg-transparent outline-none text-[14px] text-[#F2F6FF] placeholder:text-[#55648A]"
              />
            </div>
            <div className="max-h-72 overflow-y-auto py-1.5">
              {filtered.map((i) => (
                <button
                  key={i.href}
                  className="w-full flex items-center justify-between px-4 py-2.5 text-left hover:bg-[rgba(23,35,59,0.7)] transition-colors"
                  onClick={() => { onOpenChange(false); router.push(i.href); }}
                >
                  <span className="text-[13.5px] text-[#F2F6FF]">{i.label}</span>
                  <span className="text-[11px] text-[#55648A]">{i.hint}</span>
                </button>
              ))}
              {filtered.length === 0 && <p className="px-4 py-3 text-[12.5px] text-[#55648A]">No matches.</p>}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function MobileNav() {
  const pathname = usePathname();
  return (
    <nav className="fixed bottom-0 inset-x-0 z-40 lg:hidden flex overflow-x-auto bg-[rgba(8,11,22,0.95)] border-t border-[rgba(124,141,176,0.12)] backdrop-blur-md">
      {NAV.map((n) => {
        const active = pathname.startsWith(n.href);
        return (
          <Link key={n.href} href={n.href} className={`flex flex-col items-center gap-0.5 px-3 py-2.5 min-w-[68px] ${active ? "text-[#45E4FF]" : "text-[#7C8DB0]"}`}>
            <Glyph name={n.glyph} size={18} />
            <span className="text-[9px]">{n.label.split(" ")[0]}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export const dynamic = "force-dynamic";
