// ─────────────────────────────────────────────────────────────────────────────
// Network & Integrations — adapter registry, health checks, API credentials,
// webhook management with HMAC signing and replay protection.
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { sha256Hex, hmacHex, randomToken } from "@/server/crypto";
import { orgAdminEmails, userEmail } from "@/server/email/dispatch";
import { sendBrandedEmail } from "@/server/email/send";
import { env } from "@/server/config";
import { horizon, soroban } from "@/server/stellar/network";
import type { Actor } from "@/server/rbac";
import { AppError } from "@/server/errors";
import { z } from "zod";
import dns from "node:dns";
import net from "node:net";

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
    { key: "X402", name: "x402 Payment Protocol", adapterKind: "http-402", capabilities: ["one_off_service_payments"], requiredConfig: ["PAID_API_URL"], configured: !!env.PAID_API_URL },
    { key: "MPP", name: "Metered Payment Protocol", adapterKind: "streaming", capabilities: ["metered_service_payments"], requiredConfig: ["PAID_API_URL"], configured: !!env.PAID_API_URL },
    { key: "ORACLE", name: "External Oracle", adapterKind: "rest", capabilities: ["fx_rates", "commodity_prices"], requiredConfig: ["ORACLE_URL"], configured: !!env.ORACLE_URL },
    { key: "ERP", name: "ERP Connector", adapterKind: "rest", capabilities: ["orders", "inventory"], requiredConfig: ["ERP_URL"], configured: !!env.ERP_URL },
    { key: "LOGISTICS", name: "Logistics Tracker", adapterKind: "rest", capabilities: ["shipment_tracking"], requiredConfig: ["LOGISTICS_URL"], configured: !!env.LOGISTICS_URL },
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

export type ExternalAdapterKind = "ORACLE" | "ERP" | "LOGISTICS";

function adapterConfig(kind: ExternalAdapterKind): { url: string; apiKey: string } {
  switch (kind) {
    case "ORACLE":
      return { url: env.ORACLE_URL, apiKey: env.ORACLE_API_KEY };
    case "ERP":
      return { url: env.ERP_URL, apiKey: env.ERP_API_KEY };
    case "LOGISTICS":
      return { url: env.LOGISTICS_URL, apiKey: env.LOGISTICS_API_KEY };
  }
}

/**
 * Generic env-gated external adapter call (Phase 8): HTTPS-only, 6s timeout,
 * optional Bearer key, 256KB response cap, normalized errors, audited.
 * Unconfigured adapters fail typed — never simulated data.
 */
export async function callAdapter(
  kind: ExternalAdapterKind,
  path: string,
  init: { method?: string; body?: unknown } = {},
  actor?: Actor,
  ip?: string
): Promise<unknown> {
  const cfg = adapterConfig(kind);
  if (!cfg.url) {
    throw new AppError("INTEGRATION_UNAVAILABLE", `${kind} adapter is not configured (${kind}_URL unset)`);
  }
  const base = cfg.url.replace(/\/$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  let url: URL;
  try {
    url = new URL(`${base}${suffix}`);
  } catch {
    throw new AppError("VALIDATION_ERROR", `Invalid ${kind} adapter URL`);
  }
  if (url.protocol !== "https:" && process.env.NODE_ENV === "production") {
    throw new AppError("CONFIGURATION_ERROR", `${kind} adapter URL must use HTTPS in production`);
  }
  const res = await fetch(url, {
    method: init.method ?? "GET",
    headers: {
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(6000),
  }).catch((err: unknown) => {
    throw new AppError("INTEGRATION_UNAVAILABLE", `${kind} adapter request failed: ${err instanceof Error ? err.message.slice(0, 160) : "network error"}`);
  });
  const text = await res.text();
  if (new TextEncoder().encode(text).byteLength > 262_144) {
    throw new AppError("INTEGRATION_UNAVAILABLE", `${kind} adapter response exceeds 256KB cap`);
  }
  if (!res.ok) {
    throw new AppError("INTEGRATION_UNAVAILABLE", `${kind} adapter responded ${res.status}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    data = text;
  }
  if (actor) {
    await audit({
      orgId: actor.orgId, actor, action: "integration.call",
      resourceType: "adapter", resourceId: kind,
      after: { path: suffix, method: init.method ?? "GET", fetchedAt: new Date().toISOString() },
      ip,
    });
  }
  return data;
}

export interface OraclePrice {
  symbol: string;
  price: string;
  source: string;
  fetchedAt: string;
}

/** XLM oracle price snapshot, or null when no oracle is configured/reachable. */
export async function fetchOraclePrice(): Promise<OraclePrice | null> {
  if (!env.ORACLE_URL) return null;
  try {
    const data = await callAdapter("ORACLE", "/price/XLM");
    const record: Record<string, unknown> =
      data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    const rawPrice = record.price ?? record.rate ?? record.value;
    if (typeof rawPrice !== "string" && typeof rawPrice !== "number") return null;
    return {
      symbol: "XLM",
      price: String(rawPrice),
      source: typeof record.source === "string" ? record.source : env.ORACLE_URL,
      fetchedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/** Fire-and-forget ERP invoice push for a confirmed settlement receipt. */
export async function pushReceiptToErp(receipt: {
  txHash: string; amountMinor: string; assetCode: string; feeMinor: string;
  fromAddress: string; toAddress: string; memo: string;
}): Promise<void> {
  if (!env.ERP_URL) return;
  try {
    await callAdapter("ERP", "/invoices", { method: "POST", body: { ...receipt, pushedAt: new Date().toISOString() } });
  } catch (err) {
    console.warn("[erp-adapter] invoice push failed:", err instanceof Error ? err.message : err);
  }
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
  void (async () => {
    const [org, creatorEmail, adminEmails] = await Promise.all([
      prisma.organization.findUnique({ where: { id: actor.orgId }, select: { name: true } }),
      userEmail(actor.id),
      orgAdminEmails(actor.orgId),
    ]);
    await sendBrandedEmail({
      eventKey: "auth.credential_created",
      recipients: [...adminEmails, ...(creatorEmail ? [creatorEmail] : [])],
      data: {
        credentialName: name,
        scopes: scopes.join(", "),
        prefix,
        orgName: org?.name ?? "your workspace",
      },
      orgId: actor.orgId,
    });
  })();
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
      secretHash: sha256Hex(secret), // only the hash is stored; plaintext shown once at creation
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

function isPrivateIp(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) {
    const o = ip.split(".").map(Number);
    return (
      o[0] === 10 ||
      o[0] === 127 ||
      (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
      (o[0] === 192 && o[1] === 168) ||
      (o[0] === 169 && o[1] === 254) ||
      (o[0] === 0 && o[1] === 0 && o[2] === 0 && o[3] === 0)
    );
  }
  if (kind === 6) {
    const lower = ip.toLowerCase();
    return lower === "::1" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd");
  }
  return true; // unparseable IPs fail closed
}

/** SSRF guard for webhook egress: HTTPS only, resolves and rejects private targets. */
async function assertWebhookUrlSafe(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Webhook URL is not a valid URL");
  }
  if (parsed.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", "Webhook URLs must use HTTPS");
  }
  const host = parsed.hostname;
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new AppError("POLICY_DENIED", "Webhook URL resolves to a private address");
    return;
  }
  const records = await dns.promises.lookup(host, { all: true });
  if (records.some((r) => isPrivateIp(r.address))) {
    throw new AppError("POLICY_DENIED", "Webhook URL resolves to a private address");
  }
}

/**
 * Deliver pending webhook entries with HMAC signature headers. Designed for
 * the worker loop. Each delivery is atomically claimed (PENDING → SENDING)
 * before any HTTP request, so concurrent workers can never send the same
 * webhook twice. A crashed worker's claims are reclaimed after 5 minutes.
 */
export async function deliverPendingWebhooks(limit = 20): Promise<{ delivered: number; failed: number }> {
  // Reclaim deliveries abandoned by an interrupted worker (crash between
  // claim and completion). Attempts are preserved for the retry budget.
  await prisma.webhookDelivery.updateMany({
    where: { status: "SENDING", lastAttemptAt: { lt: new Date(Date.now() - 5 * 60_000) } },
    data: { status: "PENDING" },
  });
  const pending = await prisma.webhookDelivery.findMany({
    where: { status: "PENDING", attempts: { lt: 5 } },
    take: limit,
    include: { endpoint: true },
  });
  let delivered = 0, failed = 0;
  for (const d of pending) {
    // CAS claim: exactly one worker wins; losers skip without sending.
    const claimed = await prisma.webhookDelivery.updateMany({
      where: { id: d.id, status: "PENDING", attempts: d.attempts },
      data: { status: "SENDING", lastAttemptAt: new Date() },
    });
    if (claimed.count !== 1) continue;
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = hmacHex(d.endpoint.secretHash, `${timestamp}.${d.payload}`);
    try {
      await assertWebhookUrlSafe(d.endpoint.url);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(d.endpoint.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-PACTERRA-Signature": `t=${timestamp},v1=${signature}`,
          "X-PACTERRA-Topic": d.event,
        },
        body: d.payload,
        signal: controller.signal,
        redirect: "error",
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
    select: {
      id: true, url: true, events: true, status: true, failureCount: true, createdAt: true,
      deliveries: {
        orderBy: { createdAt: "desc" }, take: 10,
        select: { id: true, event: true, status: true, attempts: true, responseCode: true, lastAttemptAt: true, createdAt: true },
      },
    },
  });
  const credentials = await prisma.apiCredential.findMany({
    where: { orgId, revokedAt: null },
    select: { id: true, name: true, prefix: true, scopes: true, createdAt: true, lastUsedAt: true },
  });
  return { adapters: platform, webhooks: orgEndpoints, credentials, registry: adapterRegistry() };
}
