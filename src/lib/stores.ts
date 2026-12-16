"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

interface ShellState {
  navCollapsed: boolean;
  toggleNav: () => void;
  soundEnabled: boolean;
  toggleSound: () => void;
  hapticsEnabled: boolean;
  toggleHaptics: () => void;
  theme: "dark" | "light";
  toggleTheme: () => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  toggleShortcuts: () => void;
}

export const useShell = create<ShellState>()(
  persist(
    (set) => ({
      navCollapsed: false,
      toggleNav: () => set((s) => ({ navCollapsed: !s.navCollapsed })),
      soundEnabled: false,
      toggleSound: () => set((s) => ({ soundEnabled: !s.soundEnabled })),
      hapticsEnabled: false,
      toggleHaptics: () => set((s) => ({ hapticsEnabled: !s.hapticsEnabled })),
      theme: "dark",
      toggleTheme: () => set((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
      paletteOpen: false,
      setPaletteOpen: (open) => set({ paletteOpen: open }),
      shortcutsOpen: false,
      toggleShortcuts: () => set((s) => ({ shortcutsOpen: !s.shortcutsOpen })),
    }),
    { name: "pacterra-shell" }
  )
);

/** Optional feedback tones — never autoplay; user-controlled preference. */
let audioCtx: AudioContext | null = null;
export function feedbackTone(kind: "confirm" | "submit" | "verify" | "warn" | "error"): void {
  const { soundEnabled } = useShell.getState();
  if (!soundEnabled || typeof window === "undefined") return;
  try {
    audioCtx = audioCtx ?? new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const freqs: Record<typeof kind, number[]> = {
      confirm: [660, 880],
      submit: [520, 700],
      verify: [740, 990, 1240],
      warn: [440, 350],
      error: [300, 220],
    };
    freqs[kind].forEach((f, i) => {
      const osc = audioCtx!.createOscillator();
      const gain = audioCtx!.createGain();
      osc.type = "sine";
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0.04, audioCtx!.currentTime + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx!.currentTime + i * 0.12 + 0.22);
      osc.connect(gain).connect(audioCtx!.destination);
      osc.start(audioCtx!.currentTime + i * 0.12);
      osc.stop(audioCtx!.currentTime + i * 0.12 + 0.24);
    });
  } catch {
    // audio unavailable — feedback stays visual
  }
}

export function haptic(kind: "light" | "success" | "error" = "light"): void {
  try {
    if (!useShell.getState().hapticsEnabled) return;
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      navigator.vibrate(kind === "light" ? 10 : kind === "success" ? [18, 40, 18] : [30, 60, 30]);
    }
  } catch {
    // unsupported device — ignored
  }
}
