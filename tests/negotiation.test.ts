// Negotiation rounds: alternating structured counteroffers between the buying
// and supplying organizations, with tenant isolation and turn-order rules.

import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  createProcurementRequest,
  submitQuote,
  counterQuote,
  respondToNegotiation,
  listQuoteNegotiations,
} from "@/server/domains/procurement";
import { mkUserOrg } from "./fixtures";

async function mkNegotiationFixture() {
  const buyer = await mkUserOrg(`negbuyer${Date.now()}`, "Negotiation Buyer", "OWNER", "BUYER");
  const supplier = await mkUserOrg(`negsupplier${Date.now()}`, "Negotiation Supplier", "OWNER", "SUPPLIER");
  const stranger = await mkUserOrg(`negstranger${Date.now()}`, "Stranger Org", "OWNER", "BUYER");
  const request = await createProcurementRequest(
    {
      title: "Negotiation fixture request",
      description: "Structured counteroffers",
      category: "Solar equipment",
      quantity: 1,
      unit: "units",
      budgetMinor: "2000000000",
      currency: "XLM",
      deadlineAt: null,
      inviteSupplierOrgIds: [],
    },
    buyer.actor
  );
  const quote = await submitQuote(
    { requestId: request.id, amountMinor: "1800000000", currency: "XLM", leadTimeDays: 30, terms: "FOB", validUntil: null },
    supplier.actor
  );
  return { buyer, supplier, stranger, request, quote };
}

describe("negotiation rounds", () => {
  it("alternates sides, enforces tenancy, and accept rewrites the quote", async () => {
    const fx = await mkNegotiationFixture();

    // Buyer opens with a counteroffer.
    const first = await counterQuote(
      { quoteId: fx.quote.id, amountMinor: "1700000000", leadTimeDays: 21, note: "Can you meet this price at 21 days?" },
      fx.buyer.actor
    );
    expect(first.kind).toBe("COUNTEROFFER");

    // Same side cannot counter its own offer.
    await expect(
      counterQuote({ quoteId: fx.quote.id, amountMinor: "1600000000", note: "" }, fx.buyer.actor)
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Strangers are rejected before any state changes.
    await expect(
      counterQuote({ quoteId: fx.quote.id, amountMinor: "1", note: "" }, fx.stranger.actor)
    ).rejects.toMatchObject({ code: "TENANT_ISOLATION" });

    // Supplier responds with its own round.
    await counterQuote(
      { quoteId: fx.quote.id, amountMinor: "1750000000", leadTimeDays: 25, note: "Margin floor: 1,750 at 25 days." },
      fx.supplier.actor
    );

    // Buyer accepts: quote figures now carry the negotiated values.
    const { quote: settled, negotiation } = await respondToNegotiation(
      { quoteId: fx.quote.id, accept: true, note: "Agreed." },
      fx.buyer.actor
    );
    expect(negotiation.kind).toBe("ACCEPT");
    expect(settled.amountMinor).toBe("1750000000");
    expect(settled.leadTimeDays).toBe(25);

    const thread = await listQuoteNegotiations(fx.quote.id, fx.supplier.org.id);
    expect(thread.map((r) => r.kind)).toEqual(["COUNTEROFFER", "COUNTEROFFER", "ACCEPT"]);
    expect(thread.map((r) => r.fromBuyer)).toEqual([true, false, true]);
  });

  it("declining records the round without changing the quote", async () => {
    const fx = await mkNegotiationFixture();
    await counterQuote({ quoteId: fx.quote.id, amountMinor: "1500000000", note: "Low offer" }, fx.buyer.actor);
    const { quote, negotiation } = await respondToNegotiation(
      { quoteId: fx.quote.id, accept: false, note: "Cannot go that low." },
      fx.supplier.actor
    );
    expect(negotiation.kind).toBe("DECLINE");
    expect(quote.amountMinor).toBe("1800000000");
  });

  it("closed quotes cannot be negotiated", async () => {
    const fx = await mkNegotiationFixture();
    await prisma.quote.update({ where: { id: fx.quote.id }, data: { status: "ACCEPTED" } });
    await expect(
      counterQuote({ quoteId: fx.quote.id, amountMinor: "1", note: "" }, fx.buyer.actor)
    ).rejects.toMatchObject({ code: "STATE_TRANSITION_INVALID" });
  });
});
