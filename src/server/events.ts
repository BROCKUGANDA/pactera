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
  void deliver(event.id);
  return event.id;
}

async function deliver(eventId: string): Promise<void> {
  try {
    const event = await prisma.domainEvent.findUnique({ where: { id: eventId } });
    if (!event) return;
    const endpoints = await prisma.webhookEndpoint.findMany({
      where: event.orgId ? { orgId: event.orgId, status: "ACTIVE" } : { status: "ACTIVE" },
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
          prisma.webhookDelivery.create({
            data: {
              endpointId: endpoint.id,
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
