// Temporal workflows (deterministic sandbox code — activities only via proxies).

import { proxyActivities, sleep } from "@temporalio/workflow";
import type * as activities from "./activities.js";

const acts = proxyActivities<typeof activities>({
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3 },
});

/**
 * Durable loop: dispatch webhooks + poll settlement confirmations every
 * 15 seconds. Started by the schedule in worker.ts; survives restarts.
 */
export async function DispatchLoop(): Promise<void> {
  for (;;) {
    await acts.dispatchWebhooksTick();
    await acts.pollSettlementsTick();
    await sleep("15 seconds");
  }
}
