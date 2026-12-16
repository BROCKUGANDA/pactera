import { route } from "@/server/api";
import { probeIntegration, adapterRegistry, type HealthReport } from "@/server/domains/network";
import { executorLabel } from "@/server/stellar/executor";
import { env } from "@/server/config";
import { getLatestLedger } from "@/server/stellar/status";

type HealthPayload = Awaited<ReturnType<typeof buildHealth>>;

// Probes hit Horizon/Soroban RPC/friendbot live; cache the assembled payload
// briefly so monitors and load checks do not amplify into network calls.
let cache: { at: number; payload: HealthPayload } | null = null;
const CACHE_TTL_MS = 15_000;

async function buildHealth() {
    const horizon = await probeIntegration("STELLAR_HORIZON");
    const soroban = await probeIntegration("STELLAR_SOROBAN");
    const friendbot = await probeIntegration("FRIENDBOT");
    let ledger: Awaited<ReturnType<typeof getLatestLedger>> | null = null;
    try {
      ledger = await getLatestLedger();
    } catch {
      ledger = null;
    }
    // Public surface: statuses + latency only — raw probe error detail stays server-side.
    const publicProbe = (p: HealthReport) => ({
      status: p.status,
      latencyMs: p.latencyMs,
      checkedAt: p.checkedAt,
    });
    return {
      status: horizon.status === "HEALTHY" ? "operational" : "degraded",
      network: env.STELLAR_NETWORK,
      networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
      executor: env.SETTLEMENT_EXECUTOR,
      executorLabel: executorLabel(env.SETTLEMENT_EXECUTOR),
      settlementFeeBps: env.SETTLEMENT_FEE_BPS,
      integrations: { horizon: publicProbe(horizon), soroban: publicProbe(soroban), friendbot: publicProbe(friendbot) },
      ledger,
      adapters: adapterRegistry().map((a) => ({ key: a.key, name: a.name, configured: a.configured, capabilities: a.capabilities })),
    };
}

export const GET = route(
  async () => {
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.payload;
    const payload = await buildHealth();
    cache = { at: Date.now(), payload };
    return payload;
  },
  { auth: "optional", rateLimit: { limit: 300, windowMs: 60000 } }
);
