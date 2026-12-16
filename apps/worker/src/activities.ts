// Temporal activities — thin HTTP calls into the main app's worker-token
// endpoints. All financial state lives in the main app; this process only
// provides durable scheduling.

import "dotenv/config";

const MAIN_API_URL = (process.env.MAIN_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
const WORKER_TOKEN = process.env.WORKER_TOKEN ?? "";

async function tick(path: string): Promise<unknown> {
  const res = await fetch(`${MAIN_API_URL}${path}`, {
    method: "POST",
    headers: { "x-worker-token": WORKER_TOKEN },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${path} responded ${res.status}`);
  const body = (await res.json()) as { data?: unknown };
  return body.data ?? null;
}

/** Deliver pending HMAC-signed webhooks (bounded batch in the main app). */
export async function dispatchWebhooksTick(): Promise<unknown> {
  return tick("/api/v1/webhooks/dispatch");
}

/** Observe in-flight settlement transactions and finalize confirmations. */
export async function pollSettlementsTick(): Promise<unknown> {
  return tick("/api/v1/internal/poll-instructions");
}

/** Relay unpublished outbox events to NATS (main-app side publishes on emit;
 *  this tick covers rows written while NATS was down via the outbox monitor). */
export async function relayOutboxTick(): Promise<unknown> {
  return tick("/api/v1/internal/poll-instructions");
}
