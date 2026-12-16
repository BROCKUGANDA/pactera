import { route } from "@/server/api";
import { listIntegrationsForOrg, probeAll, createApiCredential, createWebhook, deliverPendingWebhooks, WebhookSchema, callAdapter } from "@/server/domains/network";
import { prisma } from "@/server/db";
import { z } from "zod";
import { AppError } from "@/server/errors";

export const GET = route(async (ctx) => {
  return listIntegrationsForOrg(ctx.orgId);
}, { permission: "network.admin" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.union([
      z.object({ action: z.literal("probe") }),
      z.object({ action: z.literal("create_credential"), name: z.string().min(1).max(100), scopes: z.array(z.string()).default(["read"]) }),
      z.object({ action: z.literal("create_webhook") }).and(WebhookSchema),
      z.object({ action: z.literal("dispatch") }),
      z.object({ action: z.literal("revoke_credential"), id: z.string() }),
      z.object({ action: z.literal("test_webhook"), endpointId: z.string() }),
      z.object({ action: z.literal("adapter_call"), kind: z.enum(["ORACLE", "ERP", "LOGISTICS"]), path: z.string().min(1).max(300) }),
    ])
  );
  switch (input.action) {
    case "probe":
      return { reports: await probeAll() };
    case "create_credential":
      return createApiCredential(input.name, input.scopes, ctx.actor, ctx.ip);
    case "create_webhook": {
      const { action: _a, ...rest } = input;
      return createWebhook(rest, ctx.actor, ctx.ip);
    }
    case "dispatch":
      return deliverPendingWebhooks(50);
    case "revoke_credential": {
      const cred = await prisma.apiCredential.findUnique({ where: { id: input.id } });
      if (!cred || cred.orgId !== ctx.orgId) throw new AppError("NOT_FOUND", "Credential not found");
      await prisma.apiCredential.update({ where: { id: input.id }, data: { revokedAt: new Date() } });
      return { revoked: input.id };
    }
    case "adapter_call": {
      const data = await callAdapter(input.kind, input.path, {}, ctx.actor, ctx.ip);
      return { kind: input.kind, path: input.path, data, fetchedAt: new Date().toISOString() };
    }
    case "test_webhook": {
      const endpoint = await prisma.webhookEndpoint.findUnique({ where: { id: input.endpointId } });
      if (!endpoint || endpoint.orgId !== ctx.orgId) throw new AppError("NOT_FOUND", "Webhook not found");
      const delivery = await prisma.webhookDelivery.create({
        data: {
          endpointId: endpoint.id,
          event: "webhook.test",
          payload: JSON.stringify({ topic: "webhook.test", message: "PACTERRA webhook connectivity test", at: new Date().toISOString() }),
        },
      });
      const result = await deliverPendingWebhooks(1);
      return { deliveryId: delivery.id, ...result };
    }
  }
}, { permission: "network.admin", rateLimit: { limit: 30, windowMs: 60000 } });
