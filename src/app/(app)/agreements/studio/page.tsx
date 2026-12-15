"use client";

// Agreement Studio — create programmable agreements with the Obligation Graph
// editor: milestones, allocations, dependency DAG (cycle-rejected server-side
// too), evidence requirements and settlement policy. Templates seed the graph.

import React, { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, Field, Input, Textarea, Select, ErrorNote, Rise } from "@/components/ui";
import { ObligationGraph } from "@/components/widgets";
import { Glyph, GlyphName } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { feedbackTone } from "@/lib/stores";
import { toMinor, formatMinor } from "@/lib/money";

interface OrgOption { id: string; name: string; kind: string }

interface Oblig {
  key: string; title: string; description: string; allocation: string;
  dependsOn: string[]; evidence: { key: string; kind: string; title: string; required: boolean }[];
}

const TEMPLATES: Record<string, Oblig[]> = {
  "solar-equipment-3-milestone": [
    { key: "M1_DISPATCH", title: "Verified dispatch from supplier facility", description: "Goods packed, serials recorded, dispatch attestation signed.", allocation: "30", dependsOn: [], evidence: [{ key: "DISPATCH_ATTESTATION", kind: "ATTESTATION", title: "Signed dispatch attestation", required: true }, { key: "SERIALS", kind: "SERIALS", title: "Equipment serial numbers", required: true }] },
    { key: "M2_DELIVERY", title: "Delivery accepted at site", description: "Goods received and inspected against specification at destination.", allocation: "50", dependsOn: ["M1_DISPATCH"], evidence: [{ key: "DELIVERY_ATTESTATION", kind: "ATTESTATION", title: "Delivery attestation", required: true }, { key: "BUYER_ACCEPTANCE", kind: "ACCEPTANCE", title: "Buyer acceptance record", required: true }] },
    { key: "M3_INSTALL", title: "Installation verified", description: "Independent inspection confirms installation and commissioning.", allocation: "20", dependsOn: ["M2_DELIVERY"], evidence: [{ key: "INSPECTION", kind: "INSPECTION", title: "Independent inspection report", required: true }, { key: "INSTALL_DECL", kind: "DECLARATION", title: "Installer declaration", required: true }] },
  ],
  "services-2-milestone": [
    { key: "M1_KICKOFF", title: "Kickoff deliverables accepted", description: "Inception report, plan and baseline accepted by buyer.", allocation: "40", dependsOn: [], evidence: [{ key: "KICKOFF_DOC", kind: "DOCUMENT", title: "Kickoff deliverable document", required: true }] },
    { key: "M2_FINAL", title: "Final acceptance", description: "Final deliverables accepted; warranty period begins.", allocation: "60", dependsOn: ["M1_KICKOFF"], evidence: [{ key: "FINAL_DOC", kind: "DOCUMENT", title: "Final deliverable document", required: true }, { key: "ACCEPTANCE", kind: "ACCEPTANCE", title: "Buyer acceptance", required: true }] },
  ],
};

export default function StudioPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const orgs = useQuery<{ org: { id: string; name: string; kind: string } }>({ queryKey: ["org"], queryFn: () => api.get("/api/v1/organization") });
  // Suppliers are discovered from the public supplier directory
  const suppliers = useQuery<{ suppliers: { org: { id: string; name: string; kind: string } }[] }>({
    queryKey: ["suppliers"],
    queryFn: () => api.get("/api/v1/public/suppliers"),
  });

  const [form, setForm] = useState({ title: "", description: "", supplierOrgId: "", verifierOrgId: "", total: "", templateKey: "solar-equipment-3-milestone" });
  const [obligations, setObligations] = useState<Oblig[]>(TEMPLATES["solar-equipment-3-milestone"]);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const applyTemplate = (key: string) => {
    setForm((f) => ({ ...f, templateKey: key }));
    setObligations(TEMPLATES[key] ?? []);
  };

  const graphNodes = useMemo(
    () =>
      obligations.map((o) => ({
        id: o.key, key: o.key, title: o.title, status: "PENDING",
        allocationMinor: toMinor(o.allocation || "0", "XLM"),
        dependsOn: o.dependsOn,
      })),
    [obligations]
  );

  const create = useMutation({
    mutationFn: () =>
      api.post<{ id: string; reference: string }>("/api/v1/agreements", {
        title: form.title,
        description: form.description,
        buyerOrgId: orgs.data?.org.id,
        supplierOrgId: form.supplierOrgId,
        verifierOrgId: form.verifierOrgId || "",
        totalMinor: toMinor(form.total || "0", "XLM"),
        currency: "XLM",
        assetCode: "XLM",
        templateKey: form.templateKey,
        expiryAt: null,
        obligations: obligations.map((o) => ({
          key: o.key,
          title: o.title,
          description: o.description,
          kind: "PAYMENT_MILESTONE",
          allocationMinor: toMinor(o.allocation || "0", "XLM"),
          dependsOn: o.dependsOn,
          evidenceRequirements: o.evidence.map((e) => ({ key: e.key, kind: e.kind, title: e.title, description: "", required: e.required, verifierRole: "EITHER" })),
          dueAt: null,
          acceptanceWindowDays: 7,
        })),
      }),
    onSuccess: (r) => {
      feedbackTone("confirm");
      toast("ok", `Agreement ${r.reference} created`, "Send it for acceptance, then fund it from Treasury.");
      qc.invalidateQueries({ queryKey: ["agreements"] });
      router.push(`/agreements/${r.id}`);
    },
    onError: (e) => setError((e as ApiError).message),
  });

  const sum = obligations.reduce((acc, o) => acc + (Number(o.allocation) || 0), 0);
  const totalValid = form.total && Math.abs(sum - Number(form.total)) < 0.0000001;

  return (
    <div>
      <PageHeader
        glyph="agreement"
        breadcrumb="Agreements"
        title="Agreement Studio"
        subtitle="Obligations, allocations, dependency graph, evidence requirements — reviewed by both parties before funding"
      />
      <div className="grid lg:grid-cols-5 gap-4">
        <div className="lg:col-span-2 flex flex-col gap-4">
          <Panel title="Agreement header" glyph="agreement">
            <div className="flex flex-col gap-3.5">
              <Field label="Title"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Supply and installation of solar inverters — Sakena Mini-Grid" /></Field>
              <Field label="Commercial description"><Textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What is being procured, from whom, delivered where, under which terms…" /></Field>
              <Field label="Supplier">
                <Select value={form.supplierOrgId} onChange={(e) => setForm({ ...form, supplierOrgId: e.target.value })} options={[
                  { value: "", label: "Select supplier organization…" },
                  ...(suppliers.data?.suppliers ?? []).map((s) => ({ value: s.org.id, label: `${s.org.name} (${s.org.kind})` })),
                ]} />
              </Field>
              <Field label="Total value (XLM)" hint={totalValid ? undefined : `Obligation allocations currently sum to ${sum} XLM — they must equal the total`}>
                <Input type="number" step="0.0000001" min={0} value={form.total} onChange={(e) => setForm({ ...form, total: e.target.value })} placeholder="4800" />
              </Field>
              <Field label="Template">
                <Select value={form.templateKey} onChange={(e) => applyTemplate(e.target.value)} options={[
                  { value: "solar-equipment-3-milestone", label: "Solar equipment — dispatch 30 / delivery 50 / install 20" },
                  { value: "services-2-milestone", label: "Professional services — kickoff 40 / final 60" },
                  { value: "", label: "Blank" },
                ]} />
              </Field>
            </div>
          </Panel>

          <Panel title="Obligations" glyph="obligation" subtitle={`${obligations.length} milestones · allocations must sum to total`}>
            <div className="flex flex-col gap-2.5">
              {obligations.map((o) => (
                <div key={o.key} className={`rounded-[10px] border px-3.5 py-3 transition-colors ${editingKey === o.key ? "border-[rgba(69,228,255,0.5)] bg-[rgba(69,228,255,0.05)]" : "border-[rgba(124,141,176,0.16)]"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <button className="flex items-center gap-2 min-w-0 text-left" onClick={() => setEditingKey(editingKey === o.key ? null : o.key)}>
                      <Glyph name="obligation" size={14} className="text-[#F2BC68] shrink-0" />
                      <span className="mono text-[11px] text-[#45E4FF]">{o.key}</span>
                      <span className="text-[12.5px] text-[#F2F6FF] truncate">{o.title}</span>
                    </button>
                    <span className="tabular text-[12px] text-[#F2BC68] shrink-0">{formatMinor(toMinor(o.allocation || "0"), "XLM")} XLM</span>
                  </div>
                  {editingKey === o.key && (
                    <div className="mt-3 flex flex-col gap-2.5 pl-5 border-l border-[rgba(69,228,255,0.2)]">
                      <Input value={o.title} onChange={(e) => setObligations((os) => os.map((x) => (x.key === o.key ? { ...x, title: e.target.value } : x)))} />
                      <Textarea rows={2} value={o.description} onChange={(e) => setObligations((os) => os.map((x) => (x.key === o.key ? { ...x, description: e.target.value } : x)))} placeholder="Acceptance conditions…" />
                      <div className="grid grid-cols-2 gap-2">
                        <Field label="Allocation (XLM)"><Input type="number" step="0.0000001" value={o.allocation} onChange={(e) => setObligations((os) => os.map((x) => (x.key === o.key ? { ...x, allocation: e.target.value } : x)))} /></Field>
                        <Field label="Depends on">
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {obligations.filter((x) => x.key !== o.key).map((x) => {
                              const on = o.dependsOn.includes(x.key);
                              return (
                                <button
                                  key={x.key}
                                  onClick={() =>
                                    setObligations((os) =>
                                      os.map((y) =>
                                        y.key === o.key ? { ...y, dependsOn: on ? y.dependsOn.filter((d) => d !== x.key) : [...y.dependsOn, x.key] } : y
                                      )
                                    )
                                  }
                                  className={`mono text-[10px] px-1.5 py-1 rounded border ${on ? "text-[#27D7B0] border-[rgba(39,215,176,0.4)] bg-[rgba(39,215,176,0.08)]" : "text-[#55648A] border-[rgba(124,141,176,0.2)]"}`}
                                >
                                  {on ? "✓ " : ""}{x.key}
                                </button>
                              );
                            })}
                          </div>
                        </Field>
                      </div>
                      <Field label="Evidence requirements">
                        <div className="flex flex-col gap-1.5">
                          {o.evidence.map((ev, ei) => (
                            <div key={ev.key} className="flex items-center gap-2">
                              <span className="mono text-[10px] text-[#9B83FF] px-1.5 py-0.5 rounded border border-[rgba(155,131,255,0.3)]">{ev.kind}</span>
                              <span className="text-[11.5px] text-[#B8C4DE] truncate flex-1">{ev.title}</span>
                              <button onClick={() => setObligations((os) => os.map((x) => (x.key === o.key ? { ...x, evidence: x.evidence.filter((_, j) => j !== ei) } : x)))} className="text-[#55648A] hover:text-[#FF647C]"><Glyph name="close" size={12} /></button>
                            </div>
                          ))}
                          <AddEvidenceButton onAdd={(e) => setObligations((os) => os.map((x) => (x.key === o.key ? { ...x, evidence: [...x.evidence, e] } : x)))} />
                        </div>
                      </Field>
                    </div>
                  )}
                </div>
              ))}
              <Button variant="ghost" size="sm" glyph="plus" onClick={() => {
                const n = obligations.length + 1;
                setObligations((os) => [...os, { key: `M${n}`, title: `Obligation ${n}`, description: "", allocation: "", dependsOn: [], evidence: [] }]);
              }}>
                Add obligation
              </Button>
            </div>
          </Panel>

          {error && <ErrorNote message="Could not create agreement" detail={error} />}
          <Button size="lg" glyph="agreement" loading={create.isPending} disabled={!form.title || !form.supplierOrgId || !form.total || !totalValid} onClick={() => create.mutate()}>
            Create agreement
          </Button>
          <p className="text-[11px] text-[#55648A]">
            Created in DRAFT. Submit for acceptance → both parties accept → provision escrow → fund on Stellar testnet.
          </p>
        </div>

        <div className="lg:col-span-3">
          <Panel title="Obligation Graph" glyph="orbit" subtitle="Dependencies flow top → bottom. A milestone becomes settlement-eligible only after its dependencies verify.">
            {obligations.length > 0 ? (
              <ObligationGraph obligations={graphNodes} />
            ) : (
              <p className="text-[12.5px] text-[#55648A] py-10 text-center">Add obligations to build the graph.</p>
            )}
            <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
              <div className="panel px-3 py-2"><span className="text-[#55648A]">Total allocations</span><p className="tabular text-[#F2BC68]">{formatMinor(toMinor(String(sum)), "XLM")} XLM</p></div>
              <div className="panel px-3 py-2"><span className="text-[#55648A]">Evidence requirements</span><p className="tabular text-[#9B83FF]">{obligations.reduce((a, o) => a + o.evidence.length, 0)}</p></div>
              <div className="panel px-3 py-2"><span className="text-[#55648A]">Dependency edges</span><p className="tabular text-[#45E4FF]">{obligations.reduce((a, o) => a + o.dependsOn.length, 0)}</p></div>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

function AddEvidenceButton({ onAdd }: { onAdd: (e: { key: string; kind: string; title: string; required: boolean }) => void }) {
  const [kind, setKind] = useState("DOCUMENT");
  const [title, setTitle] = useState("");
  return (
    <div className="flex gap-2 items-center">
      <Select
        className="!w-auto !py-1.5 !text-[12px]"
        value={kind}
        onChange={(e) => setKind(e.target.value)}
        options={["ATTESTATION", "DOCUMENT", "INSPECTION", "SERIALS", "DECLARATION", "ACCEPTANCE"].map((k) => ({ value: k, label: k }))}
      />
      <Input className="!py-1.5 !text-[12px] flex-1" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Requirement title…" />
      <Button size="sm" variant="subtle" glyph="plus" onClick={() => {
        if (!title) return;
        onAdd({ key: kind + "_" + Math.random().toString(36).slice(2, 6).toUpperCase(), kind, title, required: true });
        setTitle("");
      }}>Add</Button>
    </div>
  );
}
