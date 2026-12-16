"use client";

// Shared labels — executor honesty strings (mirrors server executorLabel()).

export function executorLabel(executor: string): string {
  return executor === "soroban"
    ? "Soroban Escrow Vault contract"
    : "Native escrow rail — real Stellar testnet XLM (pre-contract settlement executor)";
}

export const STROOPS_PER_XLM = 10_000_000;
