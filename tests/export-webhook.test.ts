// F6/F7/F11 regression tests — export permissions + CSV formula injection,
// webhook secret non-disclosure, dispatch authentication, SSRF egress guard.
// Dispatch/export handlers are exercised over real NextRequest objects.

import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { createSession, SESSION_COOKIE } from "@/server/auth";
import { env } from "@/server/config";
import { sha256Hex } from "@/server/crypto";
import { createWebhook, deliverPendingWebhooks, listIntegrationsForOrg } from "@/server/domains/network";
import { GET as exportGET } from "@/app/api/v1/export/[entity]/route";
import { POST as dispatchPOST } from "@/app/api/v1/webhooks/dispatch/route";
import { mkUserOrg } from "./fixtures";

async function sessionCookieFor(userId: string, orgId: string): Promise<string> {
  const { token } = await createSession(userId, orgId);
  return `${SESSION_COOKIE}=${token}`;
}

describe("export permissions (F11)", () => {
  it("BUYER cannot export the audit trail (audit.read)", async () => {
    const buyer = await mkUserOrg("exp-buyer", "Export Buyer Org", "BUYER");
    const req = new NextRequest("http://localhost/api/v1/export/audit", {
      headers: { cookie: await sessionCookieFor(buyer.user.id, buyer.org.id) },
    });
    const res = await exportGET(req, { params: Promise.resolve({ entity: "audit" }) });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("OWNER export neutralizes spreadsheet formula cells", async () => {
    const owner = await mkUserOrg("exp-owner", "Export Owner Org", "OWNER");
    await prisma.agreement.create({
      data: {
        orgId: owner.org.id, reference: `PT-EXP-${Date.now()}`, title: "=SUM(A1:A9)",
        totalMinor: "1000", buyerOrgId: owner.org.id, supplierOrgId: owner.org.id,
        createdById: owner.user.id, status: "DRAFT",
      },
    });
    const req = new NextRequest("http://localhost/api/v1/export/agreements", {
      headers: { cookie: await sessionCookieFor(owner.user.id, owner.org.id) },
    });
    const res = await exportGET(req, { params: Promise.resolve({ entity: "agreements" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    const csvText = await res.text();
    expect(csvText).toContain("'=SUM(A1:A9)");
    expect(csvText).not.toMatch(/^=SUM/m);
  });
});

describe("webhook dispatch authentication (F7)", () => {
  it("rejects unauthenticated dispatch and accepts the worker token", async () => {
    const noToken = new NextRequest("http://localhost/api/v1/webhooks/dispatch", { method: "POST" });
    const denied = await dispatchPOST(noToken);
    expect(denied.status).toBe(401);

    const wrongToken = new NextRequest("http://localhost/api/v1/webhooks/dispatch", {
      method: "POST",
      headers: { "x-worker-token": "wrong-token-value-that-is-long-enough-32ch" },
    });
    expect((await dispatchPOST(wrongToken)).status).toBe(401);

    const valid = new NextRequest("http://localhost/api/v1/webhooks/dispatch", {
      method: "POST",
      headers: { "x-worker-token": env.WORKER_TOKEN },
    });
    const ok = await dispatchPOST(valid);
    expect(ok.status).toBe(200);
  });
});

describe("webhook secrets (F6) + SSRF guard (F7)", () => {
  it("never discloses the signing secret after creation; only its hash is stored", async () => {
    const owner = await mkUserOrg("wh-owner", "Webhook Org", "OWNER");
    const created = await createWebhook({ url: "https://127.0.0.1/hook", events: ["*"] }, owner.actor);
    expect(created.secret).toMatch(/^whsec_/);

    const row = await prisma.webhookEndpoint.findUnique({ where: { id: created.id } });
    expect(row?.secretHash).toBe(sha256Hex(created.secret));

    const listed = await listIntegrationsForOrg(owner.org.id);
    const serialized = JSON.stringify(listed);
    expect(serialized).not.toContain(created.secret);
    expect(serialized).not.toContain(sha256Hex(created.secret));
  });

  it("refuses delivery to private-IP webhook targets", async () => {
    const owner = await mkUserOrg("wh-ssrf", "SSRF Org", "OWNER");
    const endpoint = await createWebhook({ url: "https://127.0.0.1/internal", events: ["*"] }, owner.actor);
    const delivery = await prisma.webhookDelivery.create({
      data: { endpointId: endpoint.id, event: "agreement.created", payload: "{}", status: "PENDING" },
    });
    const result = await deliverPendingWebhooks(5);
    expect(result.delivered).toBe(0);
    const after = await prisma.webhookDelivery.findUnique({ where: { id: delivery.id } });
    expect(after?.status).not.toBe("DELIVERED");
    expect(after?.responseCode).toBeNull();
  });
});
