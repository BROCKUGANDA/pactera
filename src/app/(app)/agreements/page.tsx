"use client";

// Agreements — Orbital Agreement Cards, funded-state visibility, entry to Studio.
// Adds: status filters, expiring-soon radar, template quick-start, CSV export.

import React, { useMemo, useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { PageHeader, Skeleton, EmptyState, Button, Panel, Dialog, ErrorNote } from "@/components/ui";
import { OrbitalAgreementCard } from "@/components/widgets";
import { Countdown } from "@/components/bits";
import { Glyph, GlyphName } from "@/components/glyphs";
import { executorLabel } from "@/lib/labels";
import { formatMinor } from "@/lib/money";

interface AgreementRow {
  id: string; reference: string; title: string; status: string; totalMinor: string; currency: string; executor: string;
  expiryAt?: string | null; revision?: number;
  supplierOrg: { name: string }; buyerOrg: { name: string };
  obligations: { status: string; title: string; key: string; kind?: string; dueAt?: string | null }[];
}

const STATUS_FILTERS = ["ALL", "ACTIVE", "FUNDED", "DRAFT", "PENDING_ACCEPTANCE", "SETTLING", "COMPLETED", "DISPUTED"] as const;

const TEMPLATES: { key: string; name: string; glyph: GlyphName; summary: string; milestones: string }[] = [
  { key: "solar-equipment-3-milestone", name: "Solar equipment · 3 milestones", glyph: "procurement", summary: "Delivery, installation and acceptance — evidence bundles at every gate.", milestones: "3 payment milestones" },
  { key: "services-deliverable", name: "Professional services · deliverable-based", glyph: "order", summary: "Discovery, build, handover with acceptance review windows.", milestones: "3 service obligations" },
  { key: "hardware-pilot", name: "Hardware pilot · single release", glyph: "pulse", summary: "One delivery, one inspection, one release — ideal for a first run.", milestones: "1 milestone" },
  { key: "maintenance-retainer", name: "Maintenance · recurring", glyph: "treasury", summary: "Periodic service windows with SLA evidence requirements.", milestones: "4 windows" },
];

export default function AgreementsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data, isLoading, error } = useQuery<{ agreements: AgreementRow[] }>({
    queryKey: ["agreements"],
    queryFn: () => api.get("/api/v1/agreements"),
  });
  const [filter, setFilter] = useState<(typeof STATUS_FILTERS)[number]>("ALL");
  const [templatesOpen, setTemplatesOpen] = useState(false);

  // ?template=key deep-link from the command palette opens the library preselected
  useEffect(() => {
    if (searchParams.get("new") === "template") setTemplatesOpen(true);
  }, [searchParams]);

  const agreements = data?.agreements ?? [];
  const filtered = useMemo(
    () => (filter === "ALL" ? agreements : agreements.filter((a) => a.status === filter)),
    [agreements, filter]
  );
  const expiring = useMemo(() => {
    const cutoff = Date.now() + 14 * 86_400_000;
    return agreements.filter((a) => a.expiryAt && new Date(a.expiryAt).getTime() <= cutoff && ["ACTIVE", "FUNDED"].includes(a.status));
  }, [agreements]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of agreements) map.set(a.status, (map.get(a.status) ?? 0) + 1);
    return map;
  }, [agreements]);

  return (
    <div>
      <PageHeader
        glyph="agreement"
        breadcrumb="Agreements"
        title="Agreement Studio"
        subtitle="Programmable commercial agreements — obligations, evidence requirements, allocations and settlement policy in one structure"
        actions={
          <>
            <a href="/api/v1/export/agreements" download className="inline-flex">
              <Button variant="ghost" size="sm" glyph="evidence">Export</Button>
            </a>
            <Button variant="ghost" glyph="intelligence" onClick={() => setTemplatesOpen(true)}>Templates</Button>
            <Link href="/agreements/studio"><Button glyph="plus">New agreement</Button></Link>
          </>
        }
      />

      {expiring.length > 0 && (
        <div className="panel panel-glow px-5 py-3.5 mb-5 border-l-2 !border-l-[#DFA84E]">
          <div className="flex items-center gap-2 mb-2.5">
            <Glyph name="warning" size={15} className="text-[#DFA84E]" />
            <p className="text-[13px] font-medium text-[#F5F2E8]">Expiring within 14 days — plan renewal or amendment</p>
          </div>
          <ul className="flex flex-col gap-1.5">
            {expiring.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
                <Link href={`/agreements/${a.id}`} className="mono text-[11.5px] text-[#82AEDC] hover:underline">{a.reference}</Link>
                <span className="text-[#C8CCBB] truncate max-w-[280px]">{a.title}</span>
                <Countdown to={a.expiryAt ?? null} label="expired" />
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Status filter chips with live counts */}
      <div className="flex flex-wrap gap-1.5 mb-5">
        {STATUS_FILTERS.map((s) => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={`chip ${filter === s ? "chip-ready" : "chip-muted"} transition-colors`}
          >
            {s === "ALL" ? `all · ${agreements.length}` : `${s.replace(/_/g, " ").toLowerCase()} · ${counts.get(s) ?? 0}`}
          </button>
        ))}
      </div>

      {error && <ErrorNote message="Agreements failed to load" detail={error.message} />}
      {isLoading && <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">{[...Array(3)].map((_, i) => <Skeleton key={i} h={210} />)}</div>}
      {!isLoading && filtered.length === 0 && (
        <EmptyState
          glyph="agreement"
          title={filter === "ALL" ? "No agreements yet" : `No ${filter.replace(/_/g, " ").toLowerCase()} agreements`}
          detail={filter === "ALL"
            ? "Create an agreement with milestone obligations and evidence requirements — then fund it on Stellar testnet and watch the proof-carrying transaction lifecycle run end to end."
            : "Try a different status filter, or create a new agreement."}
          action={filter === "ALL"
            ? <div className="flex gap-2"><Link href="/agreements/studio"><Button glyph="plus">Create the first agreement</Button></Link><Button variant="ghost" glyph="intelligence" onClick={() => setTemplatesOpen(true)}>Start from a template</Button></div>
            : undefined}
        />
      )}
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filtered.map((a) => {
          const milestones = a.obligations.filter((o) => !o.kind || o.kind === "PAYMENT_MILESTONE");
          const done = milestones.filter((o) => o.status === "RELEASED").length;
          const next = milestones.find((o) => !["RELEASED", "CANCELLED"].includes(o.status));
          return (
            <Link key={a.id} href={`/agreements/${a.id}`}>
              <OrbitalAgreementCard
                reference={a.reference}
                title={a.title}
                status={a.status}
                totalMinor={a.totalMinor}
                currency={a.currency}
                milestonesDone={done}
                milestonesTotal={milestones.length}
                nextObligation={next?.title}
                supplier={a.supplierOrg?.name ?? "—"}
                executor={executorLabel(a.executor)}
              />
            </Link>
          );
        })}
      </div>

      <TemplateLibrary open={templatesOpen} onClose={() => setTemplatesOpen(false)} onPick={(key) => router.push(`/agreements/studio?template=${key}`)} />
    </div>
  );
}

// ── Template library — quick-start structures for Agreement Studio ────────────
function TemplateLibrary({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (key: string) => void }) {
  return (
    <Dialog open={open} onOpenChange={onClose} title="Agreement templates" description="Proven obligation structures — pick one and Studio pre-fills the milestones, evidence requirements and allocation policy." wide>
      <div className="grid sm:grid-cols-2 gap-3">
        {TEMPLATES.map((t) => (
          <button
            key={t.key}
            onClick={() => { onClose(); onPick(t.key); }}
            className="panel px-4 py-4 text-left hover:border-[rgba(232,138,92,0.4)] hover:bg-[rgba(26,34,20,0.6)] transition-all group"
          >
            <div className="flex items-center gap-2.5 mb-2">
              <span className="w-8 h-8 rounded-lg panel flex items-center justify-center text-[#E88A5C]">
                <Glyph name={t.glyph} size={16} />
              </span>
              <p className="font-display text-[13.5px] font-semibold text-[#F5F2E8]">{t.name}</p>
            </div>
            <p className="text-[12px] text-[#97A18B]">{t.summary}</p>
            <p className="text-[10.5px] text-[#6E7A62] mt-2 mono">{t.milestones}</p>
            <p className="text-[11.5px] text-[#E88A5C] mt-2 opacity-0 group-hover:opacity-100 transition-opacity">Use template →</p>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
