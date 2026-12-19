// Branded transactional email — template catalogue completeness, escaping,
// Resend payload shape (fetch stubbed; no network), recipient dedupe.

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  escapeHtml,
  renderEventEmail,
  renderBrandedEmail,
  type EmailEventKey,
} from "@/server/email/templates";
import { formatXlmMinor } from "@/server/email/dispatch";

const SAMPLE = {
  name: "Amina Tester",
  orgName: "Helios Grid Ltd",
  trialEndsAt: "2026-12-23",
  inviter: "Kofi Sinkala",
  role: "MEMBER",
  ttlDays: 7,
  inviteUrl: "https://pactera.aiazimara.com/invite?token=tok123",
  email: "kofi@example.com",
  when: "2026-12-16 12:00",
  device: "Chrome on Windows",
  credentialName: "ci-sync",
  scopes: "intelligence.read",
  prefix: "pt_test_ab12cd34",
  daysRemaining: 2,
  plan: "pro",
  cycle: "monthly",
  amount: "$79.00",
  reference: "pacterra_abc_1",
  refundReference: "refund_xyz",
  periodEndsAt: "2027-01-15",
  agreementTitle: "Solar equipment procurement",
  agreementId: "agr_123",
  totalAmount: "1,990 XLM",
  counterparty: "AfriSolar Manufacturing",
  milestone: "M2 — Delivery acceptance",
  bundleReference: "bundle_9",
  reason: "Serial numbers mismatch",
  resolution: "REFUND — goods short-shipped",
  requestTitle: "40 x 5kW hybrid inverters",
  supplierName: "AfriSolar Manufacturing",
  buyerName: "Helios Grid Ltd",
  agentName: "Procurement Agent",
  operation: "paid_api.purchase",
  kind: "x402",
  txHash: "abc123txhash",
};

const ALL_EVENTS: EmailEventKey[] = [
  "auth.welcome_trial",
  "auth.member_invited",
  "auth.member_joined",
  "auth.passkey_added",
  "auth.credential_created",
  "billing.trial_ending",
  "billing.trial_expired",
  "billing.activated",
  "billing.refund_initiated",
  "billing.refund_completed",
  "agreement.created",
  "agreement.accepted",
  "agreement.funded",
  "agreement.completed",
  "agreement.cancelled",
  "evidence.submitted",
  "evidence.verified",
  "evidence.rejected",
  "settlement.released",
  "settlement.refunded",
  "dispute.opened",
  "dispute.resolved",
  "procurement.quote_submitted",
  "procurement.po_awarded",
  "agent.purchase_settled",
  "agent.policy_denied",
];

describe("event catalogue", () => {
  it("renders every event with brand, subject and both bodies", () => {
    for (const key of ALL_EVENTS) {
      const { subject, html, text } = renderEventEmail(key, SAMPLE);
      expect(subject.length, key).toBeGreaterThan(8);
      expect(html, key).toContain("PACTERRA");
      expect(html.toLowerCase(), key).toContain("commerce, proved. payments, programmed.");
      expect(text, key).toContain("PACTERRA");
      expect(text.length, key).toBeGreaterThan(40);
    }
  });

  it("subjects are distinct per event (no copy-paste collisions)", () => {
    const subjects = ALL_EVENTS.map((k) => renderEventEmail(k, SAMPLE).subject);
    expect(new Set(subjects).size).toBe(subjects.length);
  });

  it("escapes injected markup in interpolated values", () => {
    const { html, text } = renderEventEmail("auth.member_invited", {
      ...SAMPLE,
      orgName: "<script>alert(1)</script>",
      inviter: '"><img src=x onerror=alert(2)>',
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain('onerror=alert(2)>');
    expect(text).toContain("<script>alert(1)</script>"); // text body is plain by design
  });
});

describe("escapeHtml + formatXlmMinor", () => {
  it("escapes all five entities", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
  it("formats 7-decimal minor units", () => {
    expect(formatXlmMinor("19900000000")).toBe("1,990 XLM");
    expect(formatXlmMinor("500000")).toBe("0.05 XLM");
    expect(formatXlmMinor("0")).toBe("0 XLM");
    expect(formatXlmMinor("123456789")).toBe("12.3456789 XLM");
  });
});

describe("sendBrandedEmail (Resend stubbed)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("RESEND_API_KEY", "re_test_stubbed_key");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("posts branded payload and dedupes recipients", async () => {
    const { sendBrandedEmail } = await import("@/server/email/send");
    let captured: { url: string; body: Record<string, unknown> } | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        captured = { url, body: JSON.parse(init.body) as Record<string, unknown> };
        return { ok: true, status: 200, json: async () => ({ id: "res_abc123" }) } as Response;
      })
    );
    const result = await sendBrandedEmail({
      eventKey: "billing.activated",
      recipients: ["Amina@Example.com ", "amina@example.com", "kofi@example.com"],
      data: SAMPLE,
      orgId: null,
    });
    expect(result.status).toBe("sent");
    expect(result.resendId).toBe("res_abc123");
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe("https://api.resend.com/emails");
    expect(captured!.body.to).toEqual(["amina@example.com", "kofi@example.com"]);
    expect(String(captured!.body.subject)).toContain("activated");
    expect(String(captured!.body.html)).toContain("PACTERRA");
    // Resend tag values reject dots — send.ts encodes "." as "_" (commit 6b5a6c0).
    expect(captured!.body.tags).toEqual([{ name: "event", value: "billing_activated" }]);
  });

  it("records upstream failure without throwing", async () => {
    const { sendBrandedEmail } = await import("@/server/email/send");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.resolve({
          ok: false,
          status: 422,
          json: async () => ({ message: "domain not verified" }),
        } as Response)
      )
    );
    const result = await sendBrandedEmail({
      eventKey: "auth.welcome_trial",
      recipients: ["user@example.com"],
      data: SAMPLE,
    });
    expect(result.status).toBe("failed");
    expect(result.error).toContain("422");
  });

  it("skips empty recipient lists without calling the network", async () => {
    const { sendBrandedEmail } = await import("@/server/email/send");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const result = await sendBrandedEmail({ eventKey: "auth.welcome_trial", recipients: ["", "  "], data: SAMPLE });
    expect(result.status).toBe("skipped");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("renderBrandedEmail shell", () => {
  it("places tone accent on the card border", () => {
    const { html } = renderBrandedEmail({
      subject: "s", title: "t", intro: "i", tone: "danger",
    });
    expect(html).toContain("border-top:4px solid #FF647C");
  });
});
