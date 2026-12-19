import { prisma } from "@/server/db";
import { canonicalJson } from "@/server/audit";
import { env } from "@/server/config";
import { hmacHex, randomToken } from "@/server/crypto";

export interface EmitEventInput {
  topic: string;
  orgId?: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  correlationId?: string;
}

/**
 * Transactional-outbox style event emission.
 * Events are persisted first (same logical transaction boundary as domain writes),
 * then published: to registered webhook endpoints (HMAC-signed) and recorded for
 * indexing. In production this topic stream is forwarded to NATS JetStream; the
 * application contract (topic names + payload schema) is stable across transports.
 */
export async function emitEvent(input: EmitEventInput): Promise<string> {
  const correlationId = input.correlationId ?? randomToken(12);
  const event = await prisma.domainEvent.create({
    data: {
      topic: input.topic,
      orgId: input.orgId ?? "",
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      payload: canonicalJson(input.payload),
      correlationId,
    },
  });
  // Publish asynchronously — never block the domain write on delivery.
  void deliverEvent(event.id);
  void publishToNats(event);
  return event.id;
}

// Optional NATS JetStream relay (env-gated). The DB outbox row above is the
// source of truth; relay failures never affect the domain write.
interface NatsLike {
  publish(subject: string, data: Uint8Array, opts?: { msgID?: string }): Promise<unknown>;
}

let natsPromise: Promise<NatsLike | null> | null = null;

async function publishToNats(event: {
  id: string; topic: string; orgId: string; aggregateType: string; aggregateId: string;
  payload: string; correlationId: string; createdAt: Date;
}): Promise<void> {
  if (!env.NATS_URL) return;
  try {
    natsPromise ??= (async () => {
      try {
        // Variable specifier: `nats` is an optional deployment dependency.
        const spec = "nats";
        const mod = (await import(/* webpackIgnore: true */ spec)) as {
          connect: (opts: { servers: string }) => Promise<NatsLike>;
        };
        return await mod.connect({ servers: env.NATS_URL });
      } catch (err) {
        console.warn("[events] NATS unavailable (outbox remains source of truth):", err instanceof Error ? err.message : err);
        return null;
      }
    })();
    const client = await natsPromise;
    // Never cache a failed connection forever: clear so the next event retries.
    if (!client) {
      natsPromise = null;
      return;
    }
    const jetstream = client as NatsLike & { jetstream?: () => { publish(subject: string, data: Uint8Array, opts?: { msgID?: string }): Promise<unknown> } };
    const encoded = new TextEncoder().encode(
      JSON.stringify({
        id: event.id, topic: event.topic, orgId: event.orgId,
        aggregateType: event.aggregateType, aggregateId: event.aggregateId,
        payload: JSON.parse(event.payload || "{}") as unknown,
        correlationId: event.correlationId,
        createdAt: event.createdAt.toISOString(),
      })
    );
    if (typeof jetstream.jetstream === "function") {
      await jetstream.jetstream().publish(`pacterra.events.${event.topic}`, encoded, { msgID: event.id });
    } else {
      await client.publish(`pacterra.events.${event.topic}`, encoded, { msgID: event.id });
    }
  } catch (err) {
    // Drop the cached client so the next event reconnects instead of
    // replaying every failure against a dead connection.
    natsPromise = null;
    console.warn("[events] NATS publish failed (outbox remains source of truth):", err instanceof Error ? err.message : err);
  }
}

/**
 * Schedule webhook deliveries for a persisted domain event. Idempotent: the
 * (endpointId, eventId) unique key absorbs replays from relay retries or
 * duplicate worker dispatch, so a receiver never gets the same event twice
 * from scheduling. Exported for the worker relay path and failure tests.
 */
export async function deliverEvent(eventId: string): Promise<void> {
  try {
    const event = await prisma.domainEvent.findUnique({ where: { id: eventId } });
    if (!event) return;
    if (!event.orgId) {
      // Fail closed: org-less events (legacy/agent rows) never fan out platform-wide.
      console.warn(`[events] skipping webhook delivery for org-less event ${event.topic} (${event.id})`);
      await prisma.domainEvent.update({ where: { id: eventId }, data: { publishedAt: new Date() } });
      return;
    }
    const endpoints = await prisma.webhookEndpoint.findMany({
      where: { orgId: event.orgId, status: "ACTIVE" },
    });
    const topicMatch = (endpointEvents: string) => {
      try {
        const list = JSON.parse(endpointEvents) as string[];
        return list.includes("*") || list.includes(event.topic);
      } catch {
        return false;
      }
    };
    await Promise.allSettled(
      endpoints
        .filter((e) => topicMatch(e.events))
        .map((endpoint) =>
          prisma.webhookDelivery.upsert({
            where: { endpointId_eventId: { endpointId: endpoint.id, eventId: event.id } },
            create: {
              endpointId: endpoint.id,
              eventId: event.id,
              event: event.topic,
              payload: canonicalJson({
                id: event.id,
                topic: event.topic,
                orgId: event.orgId,
                aggregateType: event.aggregateType,
                aggregateId: event.aggregateId,
                payload: JSON.parse(event.payload || "{}"),
                correlationId: event.correlationId,
                createdAt: event.createdAt,
              }),
            },
            update: {}, // already scheduled for this endpoint+event: replay-safe no-op
          })
        )
    );
    await prisma.domainEvent.update({ where: { id: eventId }, data: { publishedAt: new Date() } });
  } catch (err) {
    // Delivery failures are surfaced by the outbox monitor; never crash the caller.
    console.error("[events] delivery scheduling failed", err);
  }
}

/** Sign a webhook payload — receivers verify with the endpoint secret. */
export function signWebhook(secret: string, body: string, timestamp: string): string {
  return hmacHex(secret, `${timestamp}.${body}`);
}

export const EVENT_TOPICS = {
  agreementCreated: "agreement.created",
  agreementAccepted: "agreement.accepted",
  agreementFunded: "agreement.funded",
  agreementCompleted: "agreement.completed",
  obligationStateChanged: "obligation.state_changed",
  evidenceSubmitted: "evidence.submitted",
  evidenceVerified: "evidence.verified",
  evidenceRejected: "evidence.rejected",
  bundleChallenged: "bundle.challenged",
  disputeOpened: "dispute.opened",
  disputeResolved: "dispute.resolved",
  settlementAuthorized: "settlement.authorized",
  settlementSubmitted: "settlement.submitted",
  settlementConfirmed: "settlement.confirmed",
  settlementFailed: "settlement.failed",
  refundExecuted: "settlement.refunded",
  agentRegistered: "agent.registered",
  agentPolicyUpdated: "agent.policy.updated",
  agentExecution: "agent.execution",
  agentBlocked: "agent.blocked",
  treasuryBalanceObserved: "treasury.balance_observed",
  integrationHealth: "integration.health",
} as const;
