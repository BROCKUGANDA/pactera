// Paystack webhook — signature-verified (HMAC-SHA512 over the raw body),
// idempotent by transaction reference. This route intentionally bypasses the
// session route() kernel: Paystack signs with our secret key, not a session.
// Register this URL in the Paystack dashboard (Settings → Webhooks):
//   https://pactera.aiazimara.com/api/v1/billing/paystack/webhook
import { NextRequest, NextResponse } from "next/server";
import { env } from "@/server/config";
import { handlePaystackWebhook, verifyPaystackSignature } from "@/server/domains/billing";
import type { Actor } from "@/server/rbac";

const WEBHOOK_ACTOR: Actor = { type: "SYSTEM", id: "paystack-webhook", orgId: "", role: "OWNER" };

export async function POST(req: NextRequest): Promise<NextResponse> {
  const rawBody = await req.text();
  const signature = req.headers.get("x-paystack-signature");
  if (!verifyPaystackSignature(rawBody, signature, env.PAYSTACK_SECRET_KEY)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }
  let event: {
    event?: string;
    data?: { reference?: string; id?: number; amount?: number; status?: string };
  };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  try {
    const result = await handlePaystackWebhook({
      event: event.event ?? "",
      reference: event.data?.reference,
      paystackId: event.data?.id,
      amountMinor: event.data?.amount,
      actor: WEBHOOK_ACTOR,
    });
    return NextResponse.json({ received: true, ...result });
  } catch (err) {
    console.error("[billing:webhook]", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "handler failed" }, { status: 500 });
  }
}
