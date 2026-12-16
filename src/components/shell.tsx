"use client";

// PACTERRA application shell — collapsible nav rail, contextual header with
// organization switcher, notification centre, ⌘K command palette with live
// tenant search, keyboard shortcut overlay and toast stack.
// Predictable navigation: critical financial controls live in pages, never
// inside decorative 3D.

import React, { useEffect, useState, useCallback, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { Glyph, PacterraMark, PacterraWordmark, GlyphName } from "@/components/glyphs";
import { UpgradeBanner } from "@/components/upgrade-banner";
import { ToastStack, ToastData } from "@/components/ui";
import { Kbd, timeAgo } from "@/components/bits";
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
  { href: "/agreements/templates", label: "Templates", glyph: "agreement", group: "Operate" },
  { href: "/proof", label: "Proof Network", glyph: "proof", group: "Operate" },
  { href: "/disputes", label: "Disputes", glyph: "dispute", group: "Operate" },
  { href: "/settlement", label: "Settlement", glyph: "escrow", group: "Operate" },
  { href: "/agents", label: "AgentOS", glyph: "agent", group: "Autonomy" },
  { href: "/treasury", label: "Treasury", glyph: "treasury", group: "Capital" },
  { href: "/intelligence", label: "Intelligence", glyph: "intelligence", group: "Capital" },
  { href: "/network", label: "Network", glyph: "network", group: "Extend" },
  { href: "/organization", label: "Organization", glyph: "organization", group: "Extend" },
  { href: "/billing", label: "Billing", glyph: "treasury", group: "Extend" },
];

const SHORTCUTS: { keys: string[]; action: string }[] = [
  { keys: ["⌘", "K"], action: "Open command palette — search everything" },
  { keys: ["G", "C"], action: "Go to Command Centre" },
  { keys: ["G", "A"], action: "Go to Agreements" },
  { keys: ["G", "S"], action: "Go to Settlement" },
  { keys: ["G", "T"], action: "Go to Treasury" },
  { keys: ["G", "P"], action: "Go to Proof Network" },
  { keys: ["?"], action: "Toggle this shortcut reference" },
  { keys: ["Esc"], action: "Close overlays and dialogs" },
];

interface Me {
  user: { name: string; email: string; avatarHue: number } | null;
  activeOrg: { id: string; name: string; kind: string; publicKey: string; hasTreasury: boolean } | null;
  memberships: { orgId: string; role: string; orgName: string; orgKind: string }[];
  role: string;
}

interface NotificationsResp {
  items: { key: string; kind: string; severity: "info" | "warning" | "danger"; title: string; detail: string; href: string; at: string }[];
  unread: number;
}

const SEVERITY_STYLE: Record<string, string> = {
  info: "text-[#82AEDC] border-l-[#82AEDC]",
  warning: "text-[#DFA84E] border-l-[#DFA84E]",
  danger: "text-[#E4656F] border-l-[#E4656F]",
};

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { navCollapsed, toggleNav, paletteOpen, setPaletteOpen, soundEnabled, toggleSound, hapticsEnabled, toggleHaptics, theme, toggleTheme, shortcutsOpen, toggleShortcuts } = useShell();
  const { data: me, isError: meError } = useQuery<Me>({ queryKey: ["me"], queryFn: () => api.get<Me>("/api/v1/me") });
  // Session lost/expired: leave the hollow shell for the sign-in page.
  useEffect(() => {
    if (meError && pathname !== "/signin" && pathname !== "/signup") {
      router.push(`/signin?next=${encodeURIComponent(pathname)}`);
    }
  }, [meError, pathname, router]);
  // Theme preference → document attribute (inline init script prevents FOUC).
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  // Offline awareness: banner + stale-data honesty while disconnected.
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const notifications = useQuery<NotificationsResp>({
    queryKey: ["notifications"],
    queryFn: () => api.get<NotificationsResp>("/api/v1/notifications"),
    refetchInterval: 30_000,
  });
  const [bellOpen, setBellOpen] = useState(false);

  // Global keyboard: ⌘K palette, "?" shortcuts, G-then-key jumps.
  useEffect(() => {
    let pendingG = false;
    let gTimer: ReturnType<typeof setTimeout>;
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(!paletteOpen);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "?") {
        e.preventDefault();
        toggleShortcuts();
        return;
      }
      if (pendingG) {
        const map: Record<string, string> = { c: "/command", a: "/agreements", s: "/settlement", t: "/treasury", p: "/proof", m: "/commerce", g: "/agents", i: "/intelligence", n: "/network", o: "/organization" };
        const href = map[e.key.toLowerCase()];
        pendingG = false;
        clearTimeout(gTimer);
        if (href) {
          e.preventDefault();
          router.push(href);
        }
        return;
      }
      if (e.key.toLowerCase() === "g") {
        pendingG = true;
        gTimer = setTimeout(() => (pendingG = false), 1200);
      }
    };
    window.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", handler);
      clearTimeout(gTimer);
    };
  }, [paletteOpen, setPaletteOpen, toggleShortcuts, router]);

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

  const markAllRead = useMutation({
    mutationFn: () => api.post("/api/v1/notifications", { action: "mark_all_read" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  });

  const groups = [...new Set(NAV.map((n) => n.group))];
  const unread = notifications.data?.unread ?? 0;

  return (
    <div className="flex min-h-screen">
      {/* Nav rail */}
      <nav
        className={`fixed lg:sticky top-0 h-screen z-40 flex flex-col border-r border-[rgba(151,161,139,0.12)] bg-[rgba(11,14,9,0.92)] backdrop-blur-md transition-all duration-200 ${
          navCollapsed ? "w-[68px]" : "w-[232px]"
        } max-lg:hidden`}
      >
        <div className="flex items-center gap-2.5 px-4 h-16 border-b border-[rgba(151,161,139,0.12)]">
          <PacterraMark size={30} />
          {!navCollapsed && <PacterraWordmark />}
        </div>
        <div className="flex-1 overflow-y-auto py-3 px-2.5 flex flex-col gap-4">
          {groups.map((g) => (
            <div key={g}>
              {!navCollapsed && <p className="px-2.5 mb-1.5 text-[10px] font-semibold tracking-[0.14em] uppercase text-[#6E7A62]">{g}</p>}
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
        <div className="p-2.5 border-t border-[rgba(151,161,139,0.12)] flex flex-col gap-1">
          <button onClick={toggleShortcuts} className="nav-item w-full" title="Keyboard shortcuts (?)">
            <Glyph name="command" size={16} />
            {!navCollapsed && <span className="flex-1 text-left">Shortcuts</span>}
            {!navCollapsed && <Kbd>?</Kbd>}
          </button>
          <button onClick={toggleSound} className="nav-item w-full" title="Feedback tones (never autoplay)">
            <Glyph name={soundEnabled ? "bell" : "lock"} size={16} />
            {!navCollapsed && <span>{soundEnabled ? "Tones on" : "Tones off"}</span>}
          </button>
          <button onClick={toggleHaptics} className="nav-item w-full" title="Haptic feedback (supported devices only)">
            <Glyph name={hapticsEnabled ? "pulse" : "lock"} size={16} />
            {!navCollapsed && <span>{hapticsEnabled ? "Haptics on" : "Haptics off"}</span>}
          </button>
          <button onClick={toggleTheme} className="nav-item w-full" title="Toggle light/dark theme" aria-pressed={theme === "light"}>
            <Glyph name="orbit" size={16} />
            {!navCollapsed && <span>{theme === "light" ? "Light theme" : "Dark theme"}</span>}
          </button>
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
        <header className="sticky top-0 z-30 h-14 flex items-center gap-3 px-5 border-b border-[rgba(151,161,139,0.12)] bg-[rgba(11,14,9,0.85)] backdrop-blur-md">
          <Link href="/" className="lg:hidden"><PacterraMark size={24} /></Link>
          <button onClick={() => setPaletteOpen(true)} className="flex items-center gap-2 text-[12px] text-[#6E7A62] hover:text-[#C8CCBB] transition-colors panel px-3 py-1.5">
            <Glyph name="search" size={14} />
            <span>Search or jump…</span>
            <Kbd>⌘K</Kbd>
          </button>
          <div className="flex-1" />
          <WalletChip />
          <button
            onClick={() => setBellOpen((v) => !v)}
            className="relative panel px-2.5 py-1.5 text-[#97A18B] hover:text-[#F5F2E8] transition-colors"
            aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}
          >
            <Glyph name="bell" size={16} />
            {unread > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] rounded-full bg-[#E88A5C] text-[#141007] text-[10px] font-bold flex items-center justify-center px-1 tabular">
                {unread > 9 ? "9+" : unread}
              </span>
            )}
          </button>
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
                      <option key={m.orgId} value={m.orgId} className="bg-[#121710]">
                        {m.orgName}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-[13px] font-medium text-[#F5F2E8] max-w-[200px] truncate">{me.activeOrg.name}</span>
                )}
              </div>
            </div>
          )}
        </header>

        {/* Notification panel */}
        <AnimatePresence>
          {bellOpen && (
            <motion.aside
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.16 }}
              className="fixed right-4 top-[58px] z-50 w-[min(92vw,400px)] panel panel-glow overflow-hidden"
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-[rgba(151,161,139,0.12)]">
                <p className="font-display text-[13px] font-semibold text-[#F5F2E8]">Notification centre</p>
                <button
                  className="text-[11.5px] text-[#97A18B] hover:text-[#F5F2E8] transition-colors"
                  onClick={() => markAllRead.mutate()}
                  disabled={markAllRead.isPending}
                >
                  mark all read
                </button>
              </div>
              <div className="max-h-[380px] overflow-y-auto flex flex-col">
                {notifications.isLoading && <p className="px-4 py-4 text-[12.5px] text-[#97A18B]">Checking workspace…</p>}
                {notifications.data && notifications.data.items.length === 0 && (
                  <p className="px-4 py-6 text-center text-[12.5px] text-[#6E7A62]">All clear — nothing needs your attention.</p>
                )}
                {notifications.data?.items.map((n) => (
                  <button
                    key={n.key}
                    className={`text-left px-4 py-3 border-l-2 border-b border-b-[rgba(151,161,139,0.07)] hover:bg-[rgba(26,34,20,0.6)] transition-colors ${SEVERITY_STYLE[n.severity]}`}
                    onClick={() => {
                      setBellOpen(false);
                      router.push(n.href);
                    }}
                  >
                    <p className="text-[12.5px] font-medium text-[#F5F2E8]">{n.title}</p>
                    <p className="text-[11.5px] text-[#97A18B] mt-0.5 line-clamp-2">{n.detail}</p>
                    <p className="text-[10.5px] text-[#6E7A62] mt-1">{timeAgo(n.at)}</p>
                  </button>
                ))}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        {!online && (
          <div role="alert" className="mx-5 lg:mx-8 mt-4 rounded-[10px] border border-[rgba(228,101,111,0.35)] bg-[rgba(228,101,111,0.08)] px-4 py-2.5 text-[12.5px] text-[#EE9BA3]">
            You are offline — changes will not save and shown data may be stale. Reconnect to continue.
          </div>
        )}
        <UpgradeBanner />
        <main className="flex-1 px-5 lg:px-8 py-6 pb-24 lg:pb-6 max-w-[1440px] w-full mx-auto">{children}</main>
        <footer className="px-5 lg:px-8 py-3 border-t border-[rgba(151,161,139,0.08)] text-[10.5px] text-[#6E7A62] flex flex-wrap gap-3 justify-between">
          <span>PACTERRA · Stellar {process.env.NEXT_PUBLIC_NETWORK ?? "testnet"} · settlement fee disclosed before every irreversible transaction</span>
          <a href="/api/v1/public/health" className="hover:text-[#82AEDC]" target="_blank">system status</a>
        </footer>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <ShortcutsOverlay open={shortcutsOpen} onOpenChange={toggleShortcuts} />
      <MobileNav />
      <ToastHost />
    </div>
  );
}

interface FreighterLike {
  isConnected(): Promise<{ isConnected: boolean }>;
  getPublicKey(): Promise<string>;
  signMessage?: (message: string) => Promise<unknown>;
}

/**
 * Freighter wallet chip — read/connect only. Custodial testnet signing for
 * escrow operations stays server-side and labelled; no wallet secrets enter
 * the app. Renders nothing when Freighter is absent.
 */
function WalletChip() {
  const [address, setAddress] = useState<string | null>(null);
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    // Named const: feature-detecting the browser-injected Freighter API.
    const injected = (window as unknown as { freighterApi?: FreighterLike }).freighterApi;
    if (!injected) return;
    setAvailable(true);
    injected
      .isConnected()
      .then(async (r) => {
        if (r.isConnected) setAddress(await injected.getPublicKey());
      })
      .catch(() => undefined);
  }, []);

  if (!available) return null;

  const api = () => (window as unknown as { freighterApi?: FreighterLike }).freighterApi;

  const connect = async () => {
    try {
      const pk = await api()?.getPublicKey();
      if (pk) {
        setAddress(pk);
        toast("ok", "Freighter connected", `${pk.slice(0, 6)}…${pk.slice(-4)}`);
      }
    } catch {
      toast("err", "Wallet connection failed", "Freighter did not return a public key.");
    }
  };

  const signTest = async () => {
    const freighter = api();
    if (!freighter?.signMessage) return;
    try {
      await freighter.signMessage("pacterra-wallet-check");
      toast("ok", "Wallet signature received", "Freighter signed the PACTERRA check message.");
    } catch {
      toast("err", "Wallet signing failed", "The signature request was rejected in Freighter.");
    }
  };

  if (!address) {
    return (
      <button onClick={connect} className="panel px-2.5 py-1.5 text-[12px] text-[#97A18B] hover:text-[#F5F2E8] transition-colors" title="Connect Freighter wallet (read-only)">
        <span className="inline-flex items-center gap-1.5"><Glyph name="lock" size={13} /> Wallet</span>
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="chip chip-verified" title={address}>{`${address.slice(0, 6)}…${address.slice(-4)}`}</span>
      {typeof api()?.signMessage === "function" && (
        <button onClick={signTest} className="text-[11.5px] text-[#97A18B] hover:text-[#F5F2E8] transition-colors" title="Ask Freighter to sign a test message">
          sign test
        </button>
      )}
    </span>
  );
}

function ToastHost() {
  const { toasts, dismiss } = useToasts();
  return <ToastStack toasts={toasts} onDismiss={dismiss} />;
}

// ── Keyboard shortcut overlay (?) ─────────────────────────────────────────────
function ShortcutsOverlay({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => e.key === "Escape" && onOpenChange(false);
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [open, onOpenChange]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[70] bg-[rgba(6,8,4,0.7)] backdrop-blur-sm flex items-center justify-center"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          onClick={() => onOpenChange(false)}
        >
          <motion.div
            className="panel panel-glow w-[min(92vw,460px)] p-6"
            initial={{ scale: 0.96 }} animate={{ scale: 1 }} exit={{ scale: 0.97 }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-display text-[16px] font-semibold text-[#F5F2E8] mb-4 flex items-center gap-2">
              <Glyph name="command" size={17} className="text-[#E88A5C]" /> Keyboard shortcuts
            </h2>
            <ul className="flex flex-col gap-2.5">
              {SHORTCUTS.map((s) => (
                <li key={s.action} className="flex items-center justify-between gap-4">
                  <span className="text-[13px] text-[#C8CCBB]">{s.action}</span>
                  <span className="flex gap-1 shrink-0">
                    {s.keys.map((k) => <Kbd key={k}>{k}</Kbd>)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-[#6E7A62] mt-4">G-then-key jumps work everywhere except while typing in a field.</p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── Command palette — static jumps + live tenant search + recent items ───────
interface SearchResp { hits: { type: string; id: string; title: string; subtitle: string; href: string }[]; tookMs: number }

const RECENTS_KEY = "pacterra-recents";
function loadRecents(): string[] {
  if (typeof window === "undefined") return [];
  try { return JSON.parse(localStorage.getItem(RECENTS_KEY) ?? "[]"); } catch { return []; }
}
function pushRecent(href: string) {
  if (typeof window === "undefined") return;
  const next = [href, ...loadRecents().filter((h) => h !== href)].slice(0, 5);
  localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
}

function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const [recents, setRecents] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setQ("");
      setCursor(0);
      setRecents(loadRecents());
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  // Debounced live search across the workspace.
  const [hits, setHits] = useState<SearchResp["hits"]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      if (q.trim().length < 2) { setHits([]); setSearching(false); return; }
      setSearching(true);
      try {
        const res = await api.get<SearchResp>(`/api/v1/search?q=${encodeURIComponent(q.trim())}`);
        setHits(res.hits);
      } catch {
        setHits([]);
      } finally {
        setSearching(false);
      }
      setCursor(0);
    }, 220);
    return () => clearTimeout(t);
  }, [q, open]);

  // Static actions: navigation + quick creation flows.
  const navItems = NAV.filter((n) => n.label.toLowerCase().includes(q.toLowerCase()))
    .map((n) => ({ kind: "nav" as const, label: n.label, subtitle: n.group, href: n.href }));
  const actions: { kind: "action"; label: string; subtitle: string; href: string }[] =
    q.trim().length === 0
      ? [
          { kind: "action", label: "New procurement request", subtitle: "Commerce · create", href: "/commerce?new=rfq" },
          { kind: "action", label: "Draft agreement in Studio", subtitle: "Agreements · create", href: "/agreements/studio" },
          { kind: "action", label: "Register an agent", subtitle: "AgentOS · create", href: "/agents?new=1" },
          { kind: "action", label: "Schedule a treasury payment", subtitle: "Treasury · plan", href: "/treasury?new=schedule" },
        ]
      : [];

  const results: { kind: "hit" | "nav" | "action"; label: string; subtitle: string; href: string; type?: string }[] = [
    ...hits.map((h) => ({ kind: "hit" as const, label: h.title, subtitle: h.subtitle, href: h.href, type: h.type })),
    ...actions,
    ...navItems,
  ];
  const go = (href: string) => {
    pushRecent(href);
    onOpenChange(false);
    router.push(href);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, results.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    if (e.key === "Enter" && results[cursor]) { e.preventDefault(); go(results[cursor].href); }
    if (e.key === "Escape") onOpenChange(false);
  };

  const TYPE_GLYPH: Record<string, GlyphName> = {
    agreement: "agreement", rfq: "procurement", quote: "quote", supplier: "counterparty",
    agent: "agent", evidence: "evidence", instruction: "settlement", nav: "arrow-right", action: "plus", hit: "search",
  };

  const recentLabels = recents
    .map((href) => NAV.find((n) => href.startsWith(n.href)))
    .filter((n): n is (typeof NAV)[number] => Boolean(n));

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[70] bg-[rgba(6,8,4,0.7)] backdrop-blur-sm flex items-start justify-center pt-[14vh]"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          onClick={() => onOpenChange(false)}
        >
          <motion.div
            className="panel panel-glow w-[min(92vw,600px)] overflow-hidden"
            initial={{ scale: 0.96, y: -8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.97 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 px-4 py-3 border-b border-[rgba(151,161,139,0.12)]">
              <Glyph name="command" size={16} className="text-[#E88A5C]" />
              <input
                ref={inputRef}
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Search agreements, RFQs, suppliers, agents, evidence, tx hashes…"
                className="flex-1 bg-transparent outline-none text-[14px] text-[#F5F2E8] placeholder:text-[#6E7A62]"
                aria-label="Command palette search"
              />
              {searching && <span className="text-[11px] text-[#97A18B]">searching…</span>}
              <Kbd>Esc</Kbd>
            </div>
            <div className="max-h-80 overflow-y-auto py-1.5" role="listbox">
              {results.map((r, i) => (
                <button
                  key={`${r.kind}-${r.href}-${i}`}
                  role="option"
                  aria-selected={i === cursor}
                  className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${i === cursor ? "bg-[rgba(26,34,20,0.8)]" : "hover:bg-[rgba(26,34,20,0.5)]"}`}
                  onClick={() => go(r.href)}
                  onMouseEnter={() => setCursor(i)}
                >
                  <span className={i === cursor ? "text-[#E88A5C]" : "text-[#6E7A62]"}>
                    <Glyph name={(r.kind === "hit" && r.type ? TYPE_GLYPH[r.type] : TYPE_GLYPH[r.kind]) ?? "search"} size={15} />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[13.5px] text-[#F5F2E8] truncate">{r.label}</span>
                    <span className="block text-[11px] text-[#97A18B] truncate">{r.subtitle}</span>
                  </span>
                  <span className="text-[10px] uppercase tracking-[0.1em] text-[#6E7A62] shrink-0">
                    {r.kind === "hit" ? (r.type ?? "hit") : r.subtitle}
                  </span>
                </button>
              ))}
              {q.trim().length >= 2 && results.length === 0 && !searching && (
                <p className="px-4 py-4 text-[12.5px] text-[#97A18B]">No matches in this workspace.</p>
              )}
              {q.trim().length === 0 && recentLabels.length > 0 && (
                <div className="px-4 pt-2 pb-1">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#6E7A62] mb-1.5">Recent</p>
                  <div className="flex flex-wrap gap-1.5">
                    {recentLabels.map((n) => (
                      <button key={n.href} onClick={() => go(n.href)} className="chip chip-neutral">
                        <Glyph name={n.glyph} size={11} /> {n.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="px-4 py-2 border-t border-[rgba(151,161,139,0.12)] flex items-center gap-3 text-[10.5px] text-[#6E7A62]">
              <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
              <span className="flex items-center gap-1"><Kbd>↵</Kbd> open</span>
              <span className="flex items-center gap-1"><Kbd>G</Kbd>then key jumps</span>
              <span className="ml-auto">{hits.length > 0 && `${hits.length} workspace hits`}</span>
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
    <nav className="fixed bottom-0 inset-x-0 z-40 lg:hidden flex overflow-x-auto bg-[rgba(11,14,9,0.95)] border-t border-[rgba(151,161,139,0.12)] backdrop-blur-md">
      {NAV.map((n) => {
        const active = pathname.startsWith(n.href);
        return (
          <Link key={n.href} href={n.href} className={`flex flex-col items-center gap-0.5 px-3 py-2.5 min-w-[68px] ${active ? "text-[#E88A5C]" : "text-[#97A18B]"}`}>
            <Glyph name={n.glyph} size={18} />
            <span className="text-[9px]">{n.label.split(" ")[0]}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export const dynamic = "force-dynamic";
