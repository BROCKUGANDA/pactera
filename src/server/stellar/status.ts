import { horizon } from "@/server/stellar/network";

export async function getLatestLedger(): Promise<{ sequence: number; time: string } | null> {
  const ledgers = await horizon().ledgers().limit(1).order("desc").call();
  const latest = ledgers.records[0];
  if (!latest) return null;
  return { sequence: latest.sequence, time: latest.closed_at };
}
