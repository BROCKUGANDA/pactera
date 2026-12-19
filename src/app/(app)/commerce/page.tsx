"use client";

// Commerce — procurement requests, quotations, comparative analysis, award.
// Buyer and supplier perspectives share one workspace; the server decides
// perspective from the caller's role (procurement.read / quote.submit).

import React, { useMemo, useState, useEffect } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, Field, Input, Textarea, Select, StateChip, EmptyState, Skeleton, Dialog, Rise, ErrorNote, OkNote, Stat } from "@/components/ui";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { Countdown, CopyButton } from "@/components/bits";
import { feedbackTone } from "@/lib/stores";
import { toMinor, formatMinor } from "@/lib/money";

interface Quote {
  id: string; supplierOrgId: string; amountMinor: string; currency: string; leadTimeDays: number; terms: string; status: string;
  supplierOrg?: { name: string };
}
interface Request {
  id: string; reference: string; title: string; description: string; category: string;
  quantity: number; unit: string; budgetMinor: string; currency: string; status: string;
  deadlineAt?: string; createdAt: string;
  quotes: Quote[]; quoted?: boolean; categoryMatch?: boolean;
}
interface Comparison {
  quotes: { id: string; supplierName: string; amountMinor: string; amountDisplay: string; leadTimeDays: number; withinBudget: boolean; score: number; status: string; terms: string }[];
  budgetDisplay: string; methodology: string;
}
interface CatalogItem { id: string; sku: string; name: string; description: string; unitPriceMinor: string; currency: string; leadTimeDays: number; active: boolean; org?: { id: string; name: string; suppliers?: { reliability: number; verified: boolean; leadTimeDays: number } } }
interface StatsResp { open: number; evaluation: number; awarded: number; quotesAwaiting: number }

export default function CommercePage() {
  const qc = useQueryClient();
  const searchParams = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [itemOpen, setItemOpen] = useState(false);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [quoteFor, setQuoteFor] = useState<Request | null>(null);
  const [detail, setDetail] = useState<Request | null>(null);
  const [negotiateQuote, setNegotiateQuote] = useState<Quote | null>(null);

  // ?new=rfq deep-link opens the create dialog (command palette quick action)
  useEffect(() => {
    if (searchParams.get("new") === "rfq") setCreateOpen(true);
  }, [searchParams]);

  const requests = useQuery<{ requests: Request[]; perspective: string }>({ queryKey: ["procurement"], queryFn: () => api.get("/api/v1/procurement") });
  const stats = useQuery<StatsResp>({ queryKey: ["proc-stats"], queryFn: () => api.get("/api/v1/procurement?view=stats") });
  const comparison = useQuery<Comparison>({
    queryKey: ["compare", compareId],
    queryFn: () => api.get(`/api/v1/procurement/compare/${compareId}`),
    enabled: !!compareId,
  });

  const award = useMutation({
    mutationFn: (quoteId: string) => api.post("/api/v1/procurement", { action: "award", quoteId }),
    onSuccess: (r) => {
      feedbackTone("confirm");
      toast("ok", `Purchase order ${(r as { reference: string }).reference} issued`, "The award is recorded. Generate the agreement next — commerce flows into settlement.");
      setCompareId(null);
      qc.invalidateQueries({ queryKey: ["procurement"] });
    },
    onError: (e) => toast("err", "Award failed", (e as Error).message),
  });

  const decide = useMutation({
    mutationFn: (v: { quoteId: string; decision: "SHORTLISTED" | "REJECTED" }) =>
      api.post("/api/v1/procurement", { action: "decide_quote", ...v }),
    onSuccess: (r) => {
      toast("ok", `Quote ${(r as { status: string }).status.toLowerCase()}`, "The decision is recorded in the audit trail.");
      qc.invalidateQueries({ queryKey: ["compare"] });
      qc.invalidateQueries({ queryKey: ["procurement"] });
    },
    onError: (e) => toast("err", "Decision failed", (e as Error).message),
  });

  const clone = useMutation({
    mutationFn: (requestId: string) => api.post("/api/v1/procurement", { action: "clone_request", requestId }),
    onSuccess: () => {
      toast("ok", "Request cloned", "A fresh OPEN copy was created — edit scope and budget freely.");
      qc.invalidateQueries({ queryKey: ["procurement"] });
    },
    onError: (e) => toast("err", "Clone failed", (e as Error).message),
  });

  const cancel = useMutation({
    mutationFn: (requestId: string) => api.post("/api/v1/procurement", { action: "cancel_request", requestId }),
    onSuccess: () => {
      toast("ok", "Request cancelled", "Open quotes were rejected and the request closed.");
      qc.invalidateQueries({ queryKey: ["procurement"] });
    },
    onError: (e) => toast("err", "Cancel failed", (e as Error).message),
  });

  const isBuyer = requests.data?.perspective !== "SUPPLIER";

  return (
    <div>
      <PageHeader
        glyph="procurement"
        breadcrumb="Commerce"
        title="Procurement"
        subtitle={isBuyer ? "Create requests, collect quotations, compare proposals with disclosed methodology, award" : "Discover open requests and submit competitive quotations"}
        actions={
          <>
            <a href="/api/v1/export/quotes" download className="inline-flex">
              <Button variant="ghost" size="sm" glyph="evidence">Export quotes</Button>
            </a>
            <Button variant="ghost" glyph="order" onClick={() => setCatalogOpen(true)}>Catalog marketplace</Button>
            {isBuyer && <Button glyph="plus" onClick={() => setCreateOpen(true)}>New procurement request</Button>}
            {!isBuyer && <Button variant="ghost" glyph="plus" onClick={() => setItemOpen(true)}>Add catalog item</Button>}
          </>
        }
      />

      {/* Pipeline stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Stat label="Open RFQs" value={String(stats.data?.open ?? 0)} glyph="procurement" detail="Collecting quotations" />
        <Stat label="In evaluation" value={String(stats.data?.evaluation ?? 0)} glyph="intelligence" accent="solar" detail="Being compared" />
        <Stat label="Quotes awaiting" value={String(stats.data?.quotesAwaiting ?? 0)} glyph="quote" accent="nebula" detail="Submitted, undecided" />
        <Stat label="Awards issued" value={String(stats.data?.awarded ?? 0)} glyph="order" accent="plasma" detail="Purchase orders" />
      </div>

      {requests.error && <ErrorNote message="Procurement failed to load" detail={requests.error.message} />}
      {requests.isLoading && <Skeleton h={180} />}
      {requests.data?.requests.length === 0 && (
        <EmptyState
          glyph="procurement"
          title={isBuyer ? "No procurement requests yet" : "No open requests right now"}
          detail={isBuyer ? "Describe what you need — PACTERRA turns intent into a structured, settleable workflow." : "When buyers publish requests they appear here with full specifications."}
          action={isBuyer && <Button glyph="plus" onClick={() => setCreateOpen(true)}>Create the first request</Button>}
        />
      )}

      <div className="flex flex-col gap-4">
        {requests.data?.requests.map((r, i) => (
          <Rise key={r.id} i={i}>
            <div className="panel px-5 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-3">
                    <span className="mono text-[10.5px] tracking-[0.14em] text-[#6E7A62]">{r.reference}</span>
                    <StateChip state={r.status} />
                  </div>
                  <h3 className="font-display text-[15.5px] font-semibold text-[#F5F2E8] mt-1.5">{r.title}</h3>
                  <p className="text-[12.5px] text-[#97A18B] mt-1 line-clamp-2 max-w-2xl">{r.description || "No description provided."}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-display text-[17px] font-semibold text-[#DCB264] tabular">{formatMinor(r.budgetMinor, r.currency)} <span className="text-[11px] text-[#97A18B]">{r.currency}</span></p>
                  <p className="text-[11.5px] text-[#6E7A62]">{r.quantity} {r.unit} · {r.category}</p>
                  <div className="flex items-center gap-2 mt-2 justify-end">
                    <Countdown to={r.deadlineAt} />
                  </div>
                  <div className="flex gap-2 mt-2.5 justify-end">
                    {isBuyer ? (
                      <>
                        <Button size="sm" variant="ghost" glyph="intelligence" onClick={() => setDetail(r)}>Details</Button>
                        <Button size="sm" glyph="quote" onClick={() => setCompareId(r.id)} disabled={r.quotes.length === 0}>
                          Compare ({r.quotes.length})
                        </Button>
                        {r.status === "OPEN" && (
                          <>
                            <Button size="sm" variant="subtle" glyph="plus" loading={clone.isPending} onClick={() => clone.mutate(r.id)}>Clone</Button>
                            <Button size="sm" variant="danger" glyph="close" loading={cancel.isPending} onClick={() => cancel.mutate(r.id)}>Cancel</Button>
                          </>
                        )}
                      </>
                    ) : (
                      <Button size="sm" glyph="quote" onClick={() => setQuoteFor(r)} variant={r.quoted ? "ghost" : "primary"}>
                        {r.quoted ? "Revise quotation" : "Submit quotation"}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
              {r.quotes.length > 0 && (
                <div className="mt-3 pt-3 border-t border-[rgba(151,161,139,0.1)] flex flex-wrap gap-2">
                  {r.quotes.map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setNegotiateQuote(q)}
                      title="Open the structured negotiation thread"
                      className="mono text-[10.5px] px-2 py-1 rounded-md border border-[rgba(151,161,139,0.18)] text-[#C8CCBB] hover:border-[rgba(232,138,92,0.45)] hover:text-[#F5F2E8] transition-colors"
                    >
                      {q.supplierOrg?.name ?? "supplier"} · {formatMinor(q.amountMinor, q.currency)} {q.currency} · {q.leadTimeDays}d
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Rise>
        ))}
      </div>

      <CreateRequestDialog open={createOpen} onClose={() => setCreateOpen(false)} />
      <QuoteDialog request={quoteFor} onClose={() => setQuoteFor(null)} />
      <CatalogDialog open={catalogOpen} onClose={() => setCatalogOpen(false)} isBuyer={isBuyer} />
      <CreateCatalogItemDialog open={itemOpen} onClose={() => setItemOpen(false)} />
      <ComparisonDialog
        comparison={comparison.data}
        requestId={compareId}
        loading={comparison.isLoading}
        onClose={() => setCompareId(null)}
        onAward={(q) => award.mutate(q)}
        onDecide={(id, decision) => decide.mutate({ quoteId: id, decision })}
        onNegotiate={(q) => setNegotiateQuote(q)}
        deciding={decide.isPending}
        awarding={award.isPending}
        error={award.error ? (award.error as Error).message : undefined}
      />
      <RequestDetailDialog request={detail} onClose={() => setDetail(null)} />
      <NegotiationDialog quote={negotiateQuote} isBuyer={isBuyer} onClose={() => setNegotiateQuote(null)} />
    </div>
  );
}

function CreateRequestDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ title: "", description: "", category: "Solar equipment", quantity: "1", unit: "units", budget: "", deadline: "" });
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      api.post("/api/v1/procurement", {
        action: "create_request",
        title: form.title,
        description: form.description,
        category: form.category,
        quantity: Number(form.quantity) || 1,
        unit: form.unit,
        budgetMinor: toMinor(form.budget || "0", "XLM"),
        currency: "XLM",
        deadlineAt: form.deadline ? new Date(form.deadline).toISOString() : null,
      }),
    onSuccess: () => {
      feedbackTone("confirm");
      toast("ok", "Procurement request opened", "Suppliers can now discover and quote this request.");
      qc.invalidateQueries({ queryKey: ["procurement"] });
      onClose();
    },
    onError: (e) => setError((e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="New procurement request" description="Intent-to-settlement: this request can flow into quotations, an award and a funded agreement." wide>
      <div className="flex flex-col gap-3.5">
        <Field label="Title"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Supply and delivery of 40 hybrid solar inverters" /></Field>
        <Field label="Specification" hint="Describe quality, standards, delivery destination, inspection expectations.">
          <Textarea rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <div className="grid grid-cols-4 gap-3">
          <Field label="Category"><Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} options={[
            { value: "Solar equipment", label: "Solar equipment" }, { value: "Electrical infrastructure", label: "Electrical" },
            { value: "Industrial supplies", label: "Industrial" }, { value: "Professional services", label: "Services" }]} /></Field>
          <Field label="Quantity"><Input type="number" min={1} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>
          <Field label="Unit"><Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
          <Field label="Budget (XLM)"><Input type="number" step="0.0000001" min={0} value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} placeholder="4800" /></Field>
        </div>
        <Field label="Quote deadline (optional)"><Input type="date" value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} /></Field>
        {error && <ErrorNote message="Could not create request" detail={error} />}
        <div className="flex justify-end gap-2 mt-1">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="procurement" loading={create.isPending} onClick={() => create.mutate()} disabled={!form.title || !form.budget}>Open request</Button>
        </div>
      </div>
    </Dialog>
  );
}

function QuoteDialog({ request, onClose }: { request: Request | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ amount: "", leadTimeDays: "30", terms: "" });
  const [error, setError] = useState<string | null>(null);
  const submit = useMutation({
    mutationFn: () =>
      api.post("/api/v1/procurement", {
        action: "submit_quote",
        requestId: request!.id,
        amountMinor: toMinor(form.amount || "0", "XLM"),
        currency: "XLM",
        leadTimeDays: Number(form.leadTimeDays) || 30,
        terms: form.terms,
        validUntil: null,
      }),
    onSuccess: () => {
      feedbackTone("confirm");
      toast("ok", "Quotation submitted", "The buyer sees your price and lead time in comparative analysis.");
      qc.invalidateQueries({ queryKey: ["procurement"] });
      onClose();
    },
    onError: (e) => setError((e as ApiError).message),
  });
  if (!request) return null;
  return (
    <Dialog open={!!request} onOpenChange={onClose} title={`Quotation — ${request.reference}`} description={request.title}>
      <div className="flex flex-col gap-3.5">
        <div className="text-[12px] text-[#97A18B] flex gap-6">
          <span>Budget <span className="text-[#DCB264] tabular">{formatMinor(request.budgetMinor, request.currency)} {request.currency}</span></span>
          <span>Quantity <span className="text-[#C8CCBB]">{request.quantity} {request.unit}</span></span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Your price (XLM)"><Input type="number" step="0.0000001" min={0} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          <Field label="Lead time (days)"><Input type="number" min={1} value={form.leadTimeDays} onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })} /></Field>
        </div>
        <Field label="Terms"><Textarea value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })} placeholder="FOB Mombasa, 30% advance, 12-month warranty…" /></Field>
        {error && <ErrorNote message="Could not submit quotation" detail={error} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="quote" loading={submit.isPending} disabled={!form.amount} onClick={() => submit.mutate()}>Submit quotation</Button>
        </div>
      </div>
    </Dialog>
  );
}

function ComparisonDialog({
  comparison, requestId, loading, onClose, onAward, onDecide, onNegotiate, deciding, awarding, error,
}: {
  comparison?: Comparison; requestId: string | null; loading: boolean;
  onClose: () => void; onAward: (quoteId: string) => void;
  onDecide: (quoteId: string, decision: "SHORTLISTED" | "REJECTED") => void;
  onNegotiate: (quote: Quote) => void;
  deciding: boolean; awarding: boolean; error?: string;
}) {
  if (!requestId) return null;
  const best = comparison ? [...comparison.quotes].sort((a, b) => b.score - a.score)[0] : null;
  return (
    <Dialog open onOpenChange={onClose} title="Comparative analysis" description="Scores are advisory. The buying organization makes the award decision." wide>
      {loading ? <Skeleton h={200} /> : comparison && (
        <div className="flex flex-col gap-3">
          {best && (
            <div className="panel px-4 py-3 flex items-center gap-3">
              <Glyph name="intelligence" size={16} className="text-[#58D9A0]" />
              <p className="text-[12.5px] text-[#C8CCBB]">
                Recommended by disclosed methodology: <span className="text-[#F5F2E8] font-medium">{best.supplierName}</span> at {best.amountDisplay} · score {best.score}
              </p>
            </div>
          )}
          <table className="data-table rounded-[12px] overflow-hidden border border-[rgba(151,161,139,0.12)]">
            <thead><tr><th>Supplier</th><th>Price</th><th>Lead</th><th>Within budget</th><th>Score</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {comparison.quotes.map((q) => (
                <tr key={q.id}>
                  <td className="text-[#F5F2E8]">{q.supplierName}{best?.id === q.id && <span className="ml-1.5 chip chip-verified">best</span>}</td>
                  <td className="tabular">{q.amountDisplay}</td>
                  <td className="tabular">{q.leadTimeDays} d</td>
                  <td><span className={q.withinBudget ? "text-[#62C795]" : "text-[#E4656F]"}>{q.withinBudget ? "yes" : "no"}</span></td>
                  <td><span className="tabular text-[#E88A5C]">{q.score}</span></td>
                  <td><StateChip state={q.status} /></td>
                  <td>
                    <div className="flex gap-1.5">
                      {q.status === "SUBMITTED" && (
                        <>
                          <Button size="sm" variant="subtle" glyph="check" loading={deciding} onClick={() => onDecide(q.id, "SHORTLISTED")} disabled={awarding}>Shortlist</Button>
                          <Button size="sm" variant="danger" glyph="close" loading={deciding} onClick={() => onDecide(q.id, "REJECTED")} disabled={awarding}>Reject</Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        glyph="quote"
                        onClick={() =>
                          onNegotiate({
                            id: q.id, supplierOrgId: "", supplierOrg: { name: q.supplierName },
                            amountMinor: q.amountMinor, currency: "XLM", leadTimeDays: q.leadTimeDays,
                            terms: q.terms, status: q.status,
                          })
                        }
                        disabled={q.status === "ACCEPTED" || q.status === "REJECTED"}
                      >
                        Negotiate
                      </Button>
                      <Button size="sm" variant="gold" glyph="check" loading={awarding} onClick={() => onAward(q.id)} disabled={q.status === "ACCEPTED" || q.status === "REJECTED"}>
                        Award
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[11px] text-[#6E7A62] leading-relaxed border-t border-[rgba(151,161,139,0.1)] pt-2.5">
            {comparison.methodology}
          </p>
          {error && <ErrorNote message="Award failed" detail={error} />}
        </div>
      )}
    </Dialog>
  );
}

function RequestDetailDialog({ request, onClose }: { request: Request | null; onClose: () => void }) {
  if (!request) return null;
  return (
    <Dialog open onOpenChange={onClose} title={request.title} description={`${request.reference} · ${request.category}`} wide>
      <div className="flex flex-col gap-3 text-[13px] text-[#C8CCBB]">
        <p className="whitespace-pre-wrap">{request.description || "No specification recorded."}</p>
        <div className="grid grid-cols-3 gap-3 mt-1">
          <div className="panel px-3 py-2.5"><p className="text-[10.5px] uppercase tracking-wider text-[#6E7A62]">Budget</p><p className="tabular text-[#DCB264]">{formatMinor(request.budgetMinor, request.currency)} {request.currency}</p></div>
          <div className="panel px-3 py-2.5"><p className="text-[10.5px] uppercase tracking-wider text-[#6E7A62]">Quantity</p><p className="tabular">{request.quantity} {request.unit}</p></div>
          <div className="panel px-3 py-2.5"><p className="text-[10.5px] uppercase tracking-wider text-[#6E7A62]">Quotes</p><p className="tabular">{request.quotes.length}</p></div>
        </div>
        <OkNote message="Award a quotation to issue a purchase order, then generate the agreement in Agreement Studio." />
      </div>
    </Dialog>
  );
}

// ── Catalog marketplace — browse supplier SKUs; suppliers manage their own ────
function CatalogDialog({ open, onClose, isBuyer }: { open: boolean; onClose: () => void; isBuyer: boolean }) {
  const qc = useQueryClient();
  const [scope, setScope] = useState<"market" | "mine">(isBuyer ? "market" : "mine");
  const catalog = useQuery<{ items: CatalogItem[] }>({
    queryKey: ["catalog", scope],
    queryFn: () => api.get(`/api/v1/catalog?scope=${scope}`),
    enabled: open,
  });
  const toggle = useMutation({
    mutationFn: (v: { id: string; active: boolean }) => api.patch("/api/v1/catalog", v),
    onSuccess: () => {
      toast("ok", "Catalog updated");
      qc.invalidateQueries({ queryKey: ["catalog"] });
    },
    onError: (e) => toast("err", "Update failed", (e as Error).message),
  });
  const items = catalog.data?.items ?? [];
  return (
    <Dialog open={open} onOpenChange={onClose} title="Catalog marketplace" description={isBuyer ? "Verified supplier merchandise — reference a SKU when creating requests." : "Your merchandise. Buyers see active items of verified suppliers."} wide>
      <div className="flex gap-2 mb-3">
        {(["market", "mine"] as const).map((s) => (
          <button key={s} onClick={() => setScope(s)} className={`chip ${scope === s ? "chip-ready" : "chip-muted"}`}>
            {s === "market" ? "Marketplace" : "My catalog"}
          </button>
        ))}
      </div>
      {catalog.isLoading ? <Skeleton h={160} /> : items.length === 0 ? (
        <EmptyState glyph="order" title="No catalog items" detail={scope === "mine" ? "Add your first SKU so buyers can request quotations against it." : "No verified supplier merchandise published yet."} />
      ) : (
        <table className="data-table rounded-[12px] overflow-hidden border border-[rgba(151,161,139,0.12)]">
          <thead><tr><th>SKU</th><th>Item</th><th>Unit price</th><th>Lead</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id}>
                <td className="mono text-[11.5px] text-[#82AEDC]">{it.sku}</td>
                <td className="text-[#F5F2E8]">
                  {it.name}
                  {it.org && <span className="block text-[10.5px] text-[#6E7A62]">{it.org.name}{it.org.suppliers?.verified ? " · verified" : ""}{it.org.suppliers ? ` · reliability ${it.org.suppliers.reliability}` : ""}</span>}
                </td>
                <td className="tabular text-[#DCB264]">{formatMinor(it.unitPriceMinor, it.currency)} {it.currency}</td>
                <td className="tabular">{it.leadTimeDays} d</td>
                <td><StateChip state={it.active ? "ACTIVE" : "SUSPENDED"} /></td>
                <td>{scope === "mine" && (
                  <Button size="sm" variant={it.active ? "danger" : "subtle"} glyph={it.active ? "close" : "check"} loading={toggle.isPending} onClick={() => toggle.mutate({ id: it.id, active: !it.active })}>
                    {it.active ? "Deactivate" : "Activate"}
                  </Button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Dialog>
  );
}

// ── Create catalog item (suppliers) ───────────────────────────────────────────
function CreateCatalogItemDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ sku: "", name: "", description: "", price: "", leadTimeDays: "30" });
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      api.post("/api/v1/catalog", {
        action: "create",
        sku: form.sku,
        name: form.name,
        description: form.description,
        unitPriceMinor: toMinor(form.price || "0", "XLM"),
        currency: "XLM",
        leadTimeDays: Number(form.leadTimeDays) || 30,
      }),
    onSuccess: () => {
      feedbackTone("confirm");
      toast("ok", "Catalog item created", "Buyers browsing the marketplace can now quote this SKU.");
      qc.invalidateQueries({ queryKey: ["catalog"] });
      onClose();
    },
    onError: (e) => setError((e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="Add catalog item" description="Publish a SKU buyers can build procurement requests from.">
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-2 gap-3">
          <Field label="SKU"><Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} placeholder="INV-H40" /></Field>
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Hybrid solar inverter 4kW" /></Field>
        </div>
        <Field label="Description"><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Specification, certifications, warranty…" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Unit price (XLM)"><Input type="number" step="0.0000001" min={0} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></Field>
          <Field label="Lead time (days)"><Input type="number" min={1} value={form.leadTimeDays} onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })} /></Field>
        </div>
        {error && <ErrorNote message="Could not create item" detail={error} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="plus" loading={create.isPending} disabled={!form.sku || !form.name || !form.price} onClick={() => create.mutate()}>Publish item</Button>
        </div>
      </div>
    </Dialog>
  );
}


// ── Negotiation thread ───────────────────────────────────────────────────────
// Structured, alternating counteroffers between buyer and supplier. The server
// enforces turn order and party membership; this dialog renders the thread and
// submits the next round.
interface NegotiationRow {
  id: string; authorOrgId: string; authorOrgName: string; fromBuyer: boolean;
  kind: "COUNTEROFFER" | "ACCEPT" | "DECLINE"; amountMinor: string;
  leadTimeDays: number | null; terms: string; note: string; createdAt: string;
}

function NegotiationDialog({ quote, isBuyer, onClose }: { quote: Quote | null; isBuyer: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ amount: "", leadTimeDays: "", note: "" });
  const thread = useQuery<{ negotiations: NegotiationRow[] }>({
    queryKey: ["negotiations", quote?.id],
    queryFn: () => api.get(`/api/v1/procurement/negotiations/${quote!.id}`),
    enabled: !!quote,
  });
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["negotiations", quote?.id] });
    qc.invalidateQueries({ queryKey: ["compare"] });
    qc.invalidateQueries({ queryKey: ["procurement"] });
  };
  const counter = useMutation({
    mutationFn: () =>
      api.post("/api/v1/procurement", {
        action: "counter_quote",
        quoteId: quote!.id,
        amountMinor: toMinor(form.amount || "0", "XLM"),
        leadTimeDays: form.leadTimeDays ? Number(form.leadTimeDays) : undefined,
        note: form.note,
      }),
    onSuccess: () => {
      feedbackTone("confirm");
      toast("ok", "Counteroffer sent", "The counterparty must respond before the next round.");
      setForm({ amount: "", leadTimeDays: "", note: "" });
      invalidate();
    },
    onError: (e) => toast("err", "Counteroffer failed", (e as Error).message),
  });
  const respond = useMutation({
    mutationFn: (accept: boolean) =>
      api.post("/api/v1/procurement", { action: "respond_negotiation", quoteId: quote!.id, accept, note: form.note }),
    onSuccess: (r) => {
      const accepted = (r as { negotiation: { kind: string } }).negotiation.kind === "ACCEPT";
      feedbackTone(accepted ? "confirm" : "warn");
      toast(accepted ? "ok" : "err", accepted ? "Counteroffer accepted" : "Counteroffer declined", accepted ? "The quotation now carries the negotiated figures." : "The thread is recorded; either side may send a new offer.");
      setForm({ amount: "", leadTimeDays: "", note: "" });
      invalidate();
    },
    onError: (e) => toast("err", "Response failed", (e as Error).message),
  });
  if (!quote) return null;
  const rows = thread.data?.negotiations ?? [];
  const lastCounter = [...rows].reverse().find((r) => r.kind === "COUNTEROFFER");
  const myTurn = !lastCounter || lastCounter.fromBuyer !== isBuyer;
  return (
    <Dialog open onOpenChange={onClose} title="Negotiation thread" description={`${quote.supplierOrg?.name ?? "Quotation"} · current ${formatMinor(quote.amountMinor, quote.currency)} ${quote.currency} · ${quote.leadTimeDays}d lead`} wide>
      <div className="flex flex-col gap-3">
        {thread.isLoading ? <Skeleton h={140} /> : rows.length === 0 ? (
          <EmptyState glyph="quote" title="No negotiation rounds yet" detail="Send a structured counteroffer instead of revising the quote blindly: price, lead time and a note are recorded per round." />
        ) : (
          <ol className="flex flex-col gap-2 max-h-[280px] overflow-y-auto pr-1">
            {rows.map((r) => (
              <li key={r.id} className={`panel px-3.5 py-2.5 border-l-2 ${r.kind === "ACCEPT" ? "border-l-[#58D9A0]" : r.kind === "DECLINE" ? "border-l-[#E4656F]" : r.fromBuyer ? "border-l-[#E88A5C]" : "border-l-[#B49BD9]"}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[#F5F2E8]">
                    {r.authorOrgName} <span className="text-[#6E7A62]">({r.fromBuyer ? "buyer" : "supplier"})</span>
                  </span>
                  <span className="mono text-[10px] text-[#6E7A62]">{new Date(r.createdAt).toLocaleString()}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-1">
                  <span className={`chip ${r.kind === "ACCEPT" ? "chip-verified" : r.kind === "DECLINE" ? "chip-dispute" : "chip-muted"}`}>{r.kind}</span>
                  {r.amountMinor && <span className="tabular text-[12.5px] text-[#DCB264]">{formatMinor(r.amountMinor, "XLM")} XLM</span>}
                  {r.leadTimeDays && <span className="text-[11.5px] text-[#97A18B]">{r.leadTimeDays}d lead</span>}
                </div>
                {r.note && <p className="text-[12px] text-[#C8CCBB] mt-1 whitespace-pre-wrap">{r.note}</p>}
              </li>
            ))}
          </ol>
        )}
        <div className="grid grid-cols-3 gap-3 border-t border-[rgba(151,161,139,0.12)] pt-3">
          <Field label="Counter price (XLM)"><Input type="number" step="0.0000001" min={0} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder={formatMinor(quote.amountMinor, quote.currency)} /></Field>
          <Field label="Lead time (days)"><Input type="number" min={1} value={form.leadTimeDays} onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })} placeholder={String(quote.leadTimeDays)} /></Field>
          <Field label="Note"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Why this round is fair…" /></Field>
        </div>
        <div className="flex justify-end gap-2">
          {lastCounter && !myTurn && (
            <>
              <Button variant="danger" glyph="close" loading={respond.isPending} onClick={() => respond.mutate(false)}>Decline counter</Button>
              <Button variant="gold" glyph="check" loading={respond.isPending} onClick={() => respond.mutate(true)}>Accept counter</Button>
            </>
          )}
          <Button glyph="quote" loading={counter.isPending} disabled={!form.amount || !myTurn} onClick={() => counter.mutate()}>
            {myTurn ? "Send counteroffer" : "Awaiting counterparty"}
          </Button>
        </div>
        {!myTurn && <p className="text-[11px] text-[#6E7A62]">Your last offer is on the table. Accept, decline or wait for the counterparty to respond.</p>}
      </div>
    </Dialog>
  );
}
