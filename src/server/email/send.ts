// Resend sending path. Fire-and-forget semantics for callers: sendBrandedEmail
// never throws — failures are recorded in EmailLog and returned as a result.
// Unconfigured (no RESEND_API_KEY) = silent no-op so local/test flows without
// mail credentials behave identically, minus delivery.

import { env } from "@/server/config";
import { prisma } from "@/server/db";
import type { EmailEventKey } from "@/server/email/templates";
import { renderEventEmail } from "@/server/email/templates";

export function resendConfigured(): boolean {
  return env.RESEND_API_KEY.length >= 10;
}

export interface SendResult {
  status: "sent" | "failed" | "skipped";
  resendId?: string;
  error?: string;
}

export async function sendBrandedEmail(input: {
  eventKey: EmailEventKey;
  recipients: string[];
  data: Record<string, string | number | undefined>;
  orgId?: string | null;
}): Promise<SendResult> {
  const recipients = [...new Set(input.recipients.map((r) => r.trim().toLowerCase()).filter(Boolean))];
  const { subject, html, text } = renderEventEmail(input.eventKey, input.data);

  if (recipients.length === 0) return { status: "skipped", error: "no recipients" };
  if (!resendConfigured()) return { status: "skipped", error: "RESEND_API_KEY not configured" };

  let resendId: string | undefined;
  let error: string | undefined;
  let status: "sent" | "failed" = "sent";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.RESEND_FROM,
        to: recipients,
        subject,
        html,
        text,
        // Resend tag values allow only [A-Za-z0-9_-] — event keys contain dots.
        tags: [{ name: "event", value: input.eventKey.replaceAll(".", "_") }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => null)) as { id?: string; message?: string; name?: string } | null;
    if (!res.ok) {
      status = "failed";
      error = `${res.status}: ${json?.message ?? json?.name ?? "Resend rejected the send"}`.slice(0, 400);
    } else {
      resendId = json?.id;
    }
  } catch (err) {
    status = "failed";
    error = (err instanceof Error ? err.message : "network error").slice(0, 400);
  }

  // Evidence row (best-effort — mail correctness never depends on the log).
  try {
    await prisma.emailLog.create({
      data: {
        orgId: input.orgId ?? null,
        eventKey: input.eventKey,
        recipients: recipients.join(","),
        subject,
        status,
        resendId,
        error,
      },
    });
  } catch {
    console.warn("[email] EmailLog write failed (send result unaffected)");
  }
  if (status === "failed") {
    console.warn(`[email] ${input.eventKey} send failed: ${error}`);
  }
  return { status, resendId, error };
}
