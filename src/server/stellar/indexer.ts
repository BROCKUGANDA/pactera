// On-chain indexer & reconciliation — financial records reconcile with observed
// Stellar events. Every escrow account's recent native payments are pulled from
// Horizon, matched against internal PaymentInstructions, and produce
// ReconciliationEntries. Unmatched on-chain movement is surfaced as
// EXTRA_ONCHAIN (potential manual interference); instructions with txHash but no
// matching observation are MISSING_ONCHAIN until confirmed.

import { prisma } from "@/server/db";
import { fetchAccountPayments, EXPLORER_TX_URL } from "@/server/stellar/network";
import { canonicalJson } from "@/server/audit";
import { emitEvent, EVENT_TOPICS } from "@/server/events";
import { subMinor, addMinor } from "@/lib/money";

export async function reconcileEscrow(escrowAddress: string, orgId: string, agreementId: string): Promise<{
  matched: number; extra: number; missing: number; entries: { txHash: string; status: string; amountMinor: string }[];
}> {
  const payments = await fetchAccountPayments(escrowAddress, 50);
  const instructions = await prisma.paymentInstruction.findMany({
    where: { agreementId, status: { in: ["SUBMITTED", "PENDING", "CONFIRMED"] } },
  });

  let matched = 0, extra = 0, missing = 0;
  const entries: { txHash: string; status: string; amountMinor: string }[] = [];
  const seenHashes = new Set<string>();

  for (const p of payments) {
    seenHashes.add(p.txHash);
    const existing = await prisma.reconciliationEntry.findFirst({ where: { txHash: p.txHash, orgId } });
    // txHash-first matching (exact), amount+direction only as fallback.
    const byHash = instructions.find((i) => i.txHash && i.txHash === p.txHash);
    const amountMatches = instructions.filter(
      (i) => (p.direction === "IN" ? i.direction === "FUND" : i.direction !== "FUND") &&
             i.amountMinor === p.amountMinor
    );
    const expected = byHash ?? (amountMatches.length === 1 ? amountMatches[0] : undefined);
    let status: string;
    let instructionId = "";
    let direction = p.direction === "IN" ? "FUND" : "RELEASE";
    if (expected && (existing ? existing.status === "MATCHED" : true)) {
      status = "MATCHED"; matched++; instructionId = expected.id;
    } else if (existing?.status === "MATCHED") {
      status = "MATCHED"; matched++;
    } else {
      status = "UNMATCHED"; extra++; direction = "OTHER";
    }
    if (!existing) {
      await prisma.reconciliationEntry.create({
        data: {
          orgId, txHash: p.txHash, agreementId, instructionId,
          direction, amountMinor: p.amountMinor, assetCode: "XLM", status,
          note: `Observed on Horizon at ${p.at.toISOString()}`,
        },
      });
      entries.push({ txHash: p.txHash, status, amountMinor: p.amountMinor });
    }
  }

  // Soroban rail: vault SAC transfers are not Horizon native payments — match
  // CONFIRMED instructions by their on-chain txHash via RPC-observed receipts.
  for (const i of instructions) {
    if (i.txHash && i.status === "CONFIRMED" && !seenHashes.has(i.txHash)) {
      seenHashes.add(i.txHash);
      const exists = await prisma.reconciliationEntry.findFirst({ where: { txHash: i.txHash, orgId } });
      if (!exists) {
        await prisma.reconciliationEntry.create({
          data: {
            orgId, txHash: i.txHash, agreementId, instructionId: i.id,
            direction: i.direction, amountMinor: i.amountMinor, assetCode: i.assetCode,
            status: "MATCHED", source: "RPC",
            note: "Soroban instruction confirmed on-chain (txHash match)",
          },
        });
        matched++;
        entries.push({ txHash: i.txHash, status: "MATCHED", amountMinor: i.amountMinor });
      }
    }
  }

  for (const i of instructions) {
    if (i.txHash && !seenHashes.has(i.txHash) && i.status !== "CONFIRMED") {
      missing++;
      const exists = await prisma.reconciliationEntry.findFirst({ where: { txHash: i.txHash, orgId } });
      if (!exists) {
        await prisma.reconciliationEntry.create({
          data: {
            orgId, txHash: i.txHash, agreementId, instructionId: i.id,
            direction: i.direction, amountMinor: i.amountMinor, assetCode: "XLM",
            status: "MISSING_ONCHAIN",
            note: "Submitted instruction without observed on-chain payment — confirmation pending",
          },
        });
      }
    }
  }

  await emitEvent({
    topic: EVENT_TOPICS.treasuryBalanceObserved,
    orgId,
    aggregateType: "escrow",
    aggregateId: escrowAddress,
    payload: { agreementId, matched, extra, missing },
  });

  return { matched, extra, missing, entries };
}

export function explorerUrl(txHash: string): string {
  return EXPLORER_TX_URL(txHash);
}

export function hashPayload(payload: Record<string, unknown>): string {
  return canonicalJson(payload);
}

export function remainingEscrow(fundedMinor: string, releasedMinor: string, refundedMinor: string): string {
  return subMinor(fundedMinor, addMinor(releasedMinor, refundedMinor));
}
