// ─────────────────────────────────────────────────────────────────────────────
// Network & Integrations — adapter registry, health checks, API credentials,
// webhook management with HMAC signing and replay protection.
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { sha256Hex, hmacHex, randomToken } from "@/server/crypto";
import { env } from "@/server/config";
import { horizon, soroban } from "@/server/stellar/network";
import type { Actor } from "@/server/rbac";
import { AppError } from "@/server/errors";
import { z } from "zod";

export interface AdapterDescriptor {
  key: string;
  name: string;
  adapterKind: string;
  capabilities: string[];
  requiredConfig: string[];
  configured: boolean;
}

/** Declared adapter registry — every external dependency is explicit and replaceable. */
export function adapterRegistry(): AdapterDescriptor[] {
  return [
    { key: "STELLAR_HORIZON", name: "Stellar Horizon", adapterKind: "rest", capabilities: ["accounts", "transactions", "payments", "streams"], requiredConfig: ["STELLAR_HORIZON_URL"], configured: !!env.STELLAR_HORIZON_URL },
    { key: "STELLAR_SOROBAN", name: "Stellar Soroban RPC", adapterKind: "jsonrpc", capabilities: ["simulation", "invoke", "events"], requiredConfig: ["STELLAR_SOROBAN_RPC_URL"], configured: !!env.STELLAR_SOROBAN_RPC_URL },
    { key: "FRIENDBOT", name: "Testnet Friendbot", adapterKind: "rest", capabilities: ["account_funding"], requiredConfig: ["ENABLE_FRIENDBOT_FUNDING"], configured: env.ENABLE_FRIENDBOT_FUNDING && env.STELLAR_NETWORK === "testnet" },
    { key: "X402", name: "x402 Payment Protocol", adapterKind: "http-402", capabilities: ["one_off_service_payments"], requiredConfig: [], configured: false },
    { key: "MPP", name: "Metered Payment Protocol", adapterKind: "streaming", capabilities: ["metered_service_payments"], requiredConfig: [], configured: false },
    { key: "ORACLE", name: "External Oracle", adapterKind: "rest", capabilities: ["fx_rates", "commodity_prices"], requiredConfig: ["ORACLE_URL"], configured: false },
    { key: "ERP", name: "ERP Connector", adapterKind: "rest", capabilities: ["orders", "inventory"], requiredConfig: ["ERP_URL"], configured: false },
    { key: "NOTIFICATIONS", name: "Notification Provider", adapterKind: "webhook", capabilities: ["email", "webhook"], requiredConfig: [], configured: false },
  ];
}

export interface HealthReport {
  key: string;
  name: string;
  status: "HEALTHY" | "DEGRADED" | "DOWN" | "NOT_CONFIGURED";
  latencyMs: number;
  detail: string;
  checkedAt: string;
}

/** Bounded health probe with timeout — never crashes the caller. */
export async function probeIntegration(key: string, timeoutMs = 6000): Promise<HealthReport> {
  const descriptors = adapterRegistry();
  const descriptor = descriptors.find((d) => d.key === key);
  if (!descriptor) throw new AppError("NOT_FOUND", `Unknown integration ${key}`);
  const t0 = Date.now();
  const timeout = new Promise<HealthReport>((resolve) =>
    setTimeout(() => resolve({ key, name: descriptor.name, status: "DEGRADED", latencyMs: Date.now() - t0, detail: `Probe timed out after ${timeoutMs}ms`, checkedAt: new Date().toISOString() }), timeoutMs)
  );
  const probe = (async (): Promise<HealthReport> => {
    try {
      if (key === "STELLAR_HORIZON") {
        await horizon().root();
        return { key, name: descriptor.name, status: "HEALTHY", latencyMs: Date.now() - t0, detail: "Horizon root reachable", checkedAt: new Date().toISOString() };
      }
      if (key === "STELLAR_SOROBAN") {
        const net = await soroban().getNetwork();
        return { key, name: descriptor.name, status: "HEALTHY", latencyMs: Date.now() - t0, detail: `Soroban RPC reachable (protocol ${net.protocolVersion})`, checkedAt: new Date().toISOString() };
      }
      return { key, name: descriptor.name, status: descriptor.configured ? "HEALTHY" : "NOT_CONFIGURED", latencyMs: Date.now() - t0, detail: descriptor.configured ? "Configured" : "Adapter registered but not configured in this environment", checkedAt: new Date().toISOString() };
    } catch (err) {
      return { key, name: descriptor.name, status: "DOWN", latencyMs: Date.now() - t0, detail: (err as Error).message.slice(0, 160), checkedAt: new Date().toISOString() };
    }
  })();
  const report = await Promise.race([probe, timeout]);
  await prisma.integration.upsert({
    where: { key },
    create: { key, name: report.name, adapterKind: descriptor.adapterKind, status: report.status, latencyMs: report.latencyMs, detail: report.detail, lastCheckedAt: new Date(report.checkedAt) },
    update: { status: report.status, latencyMs: report.latencyMs, detail: report.detail, lastCheckedAt: new Date(report.checkedAt) },
  });
  return report;
}

export async function probeAll(): Promise<HealthReport[]> {
  return Promise.all(adapterRegistry().map((d) => probeIntegration(d.key)));
}

// ── API credentials ───────────────────────────────────────────────────────────

export async function createApiCredential(name: string, scopes: string[], actor: Actor, ip?: string): Promise<{
  id: string; secret: string; prefix: string; note: string;
}> {
  const secret = `pt_${env.STELLAR_NETWORK === "testnet" ? "test" : "live"}_${randomToken(24)}`;
  const prefix = secret.slice(0, 16);
  const row = await prisma.apiCredential.create({
    data: {
      orgId: actor.orgId,
      name,
      prefix,
      tokenHash: sha256Hex(secret),
      scopes: JSON.stringify(scopes),
    },
  });
  await audit({
    orgId: actor.orgId, actor, action: "network.credential_created",
    resourceType: "api_credential", resourceId: row.id,
    after: { name, scopes, prefix }, ip,
  });
  return { id: row.id, secret, prefix, note: "Store this secret now — it is hashed at rest and cannot be retrieved again." };
}

export async function authenticateApiKey(header: string | null): Promise<{ orgId: string; scopes: string[] } | null> {
  if (!header?.startsWith("Bearer pt_")) return null;
  const secret = header.slice(7);
  const cred = await prisma.apiCredential.findFirst({
    where: { tokenHash: sha256Hex(secret), revokedAt: null },
  });
  if (!cred) return null;
  await prisma.apiCredential.update({ where: { id: cred.id }, data: { lastUsedAt: new Date() } });
  return { orgId: cred.orgId, scopes: JSON.parse(cred.scopes || "[]") };
}

// ── Webhooks ─────────────────────────────────────────────────────────────────

export const WebhookSchema = z.object({
  url: z.string().url().refine((u) => u.startsWith("https://"), "Webhook URLs must use HTTPS"),
  events: z.array(z.string()).default(["*"]),
});

export async function createWebhook(input: z.infer<typeof WebhookSchema>, actor: Actor, ip?: string): Promise<{ id: string; secret: string }> {
  const secret = `whsec_${randomToken(18)}`;
  const endpoint = await prisma.webhookEndpoint.create({
    data: {
      orgId: actor.orgId,
      url: input.url,
      secretRef: secret, // endpoint secret, exposed to the owning org only
      events: JSON.stringify(input.events),
    },
  });
  await audit({
    orgId: actor.orgId, actor, action: "network.webhook_created",
    resourceType: "webhook_endpoint", resourceId: endpoint.id,
    after: { url: input.url, events: input.events }, ip,
  });
  return { id: endpoint.id, secret };
}

/** Deliver pending webhook entries with HMAC signature headers. Designed for the worker loop. */
export async function deliverPendingWebhooks(limit = 20): Promise<{ delivered: number; failed: number }> {
  const pending = await prisma.webhookDelivery.findMany({
    where: { status: "PENDING", attempts: { lt: 5 } },
    take: limit,
    include: { endpoint: true },
  });
  let delivered = 0, failed = 0;
  for (const d of pending) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = hmacHex(d.endpoint.secretRef, `${timestamp}.${d.payload}`);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(d.endpoint.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-PACTERRA-Signature": `t=${timestamp},v1=${signature}`,
          "X-PACTERRA-Topic": d.event,
        },
        body: d.payload,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        await prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: "DELIVERED", attempts: { increment: 1 }, responseCode: res.status, lastAttemptAt: new Date() } });
        delivered++;
      } else {
        await prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: "FAILED", attempts: { increment: 1 }, responseCode: res.status, lastAttemptAt: new Date() } });
        failed++;
      }
    } catch {
      await prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: d.attempts >= 4 ? "FAILED" : "PENDING", attempts: { increment: 1 }, lastAttemptAt: new Date() } });
      failed++;
    }
  }
  return { delivered, failed };
}

export async function listIntegrationsForOrg(orgId: string) {
  const platform = await prisma.integration.findMany();
  const orgEndpoints = await prisma.webhookEndpoint.findMany({
    where: { orgId },
    include: { deliveries: { orderBy: { createdAt: "desc" }, take: 10 } },
  });
  const credentials = await prisma.apiCredential.findMany({
    where: { orgId, revokedAt: null },
    select: { id: true, name: true, prefix: true, scopes: true, createdAt: true, lastUsedAt: true },
  });
  return { adapters: platform, webhooks: orgEndpoints, credentials, registry: adapterRegistry() };
}
