import { route } from "@/server/api";
import { probeIntegration, adapterRegistry } from "@/server/domains/network";
import { executorLabel } from "@/server/stellar/executor";
import { env } from "@/server/config";
import { getLatestLedger } from "@/server/stellar/status";

export const GET = route(
  async () => {
    const horizon = await probeIntegration("STELLAR_HORIZON");
    const soroban = await probeIntegration("STELLAR_SOROBAN");
    const friendbot = await probeIntegration("FRIENDBOT");
    let ledger: Awaited<ReturnType<typeof getLatestLedger>> | null = null;
    try {
      ledger = await getLatestLedger();
    } catch {
      ledger = null;
    }
    return {
      status: horizon.status === "HEALTHY" ? "operational" : "degraded",
      network: env.STELLAR_NETWORK,
      networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
      executor: env.SETTLEMENT_EXECUTOR,
      executorLabel: executorLabel(env.SETTLEMENT_EXECUTOR),
      settlementFeeBps: env.SETTLEMENT_FEE_BPS,
      integrations: { horizon, soroban, friendbot },
      ledger,
      adapters: adapterRegistry().map((a) => ({ key: a.key, name: a.name, configured: a.configured, capabilities: a.capabilities })),
    };
  },
  { auth: "optional", rateLimit: { limit: 60, windowMs: 60000 } }
);
