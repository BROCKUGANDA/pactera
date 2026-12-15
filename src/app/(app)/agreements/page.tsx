"use client";

// Agreements — Orbital Agreement Cards, funded-state visibility, entry to Studio.

import React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { PageHeader, Skeleton, EmptyState, Button } from "@/components/ui";
import { OrbitalAgreementCard } from "@/components/widgets";
import { executorLabel } from "@/lib/labels";

interface AgreementRow {
  id: string; reference: string; title: string; status: string; totalMinor: string; currency: string; executor: string;
  supplierOrg: { name: string }; buyerOrg: { name: string };
  obligations: { status: string; title: string; key: string; kind?: string }[];
}

export default function AgreementsPage() {
  const { data, isLoading } = useQuery<{ agreements: AgreementRow[] }>({
    queryKey: ["agreements"],
    queryFn: () => api.get("/api/v1/agreements"),
  });

  return (
    <div>
      <PageHeader
        glyph="agreement"
        breadcrumb="Agreements"
        title="Agreement Studio"
        subtitle="Programmable commercial agreements — obligations, evidence requirements, allocations and settlement policy in one structure"
        actions={<Link href="/agreements/studio"><Button glyph="plus">New agreement</Button></Link>}
      />
      {isLoading && <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">{[...Array(3)].map((_, i) => <Skeleton key={i} h={210} />)}</div>}
      {data?.agreements.length === 0 && (
        <EmptyState
          glyph="agreement"
          title="No agreements yet"
          detail="Create an agreement with milestone obligations and evidence requirements — then fund it on Stellar testnet and watch the proof-carrying transaction lifecycle run end to end."
          action={<Link href="/agreements/studio"><Button glyph="plus">Create the first agreement</Button></Link>}
        />
      )}
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
        {data?.agreements.map((a) => {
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
    </div>
  );
}
