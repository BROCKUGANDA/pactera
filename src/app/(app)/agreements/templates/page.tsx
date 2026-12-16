"use client";

// Agreement template library — mirrors the template keys understood by the
// Agreement Studio (`?template=` deep-link applies the obligation scaffold).

import Link from "next/link";
import { PageHeader, Panel, Button, Rise } from "@/components/ui";
import { Glyph } from "@/components/glyphs";

const TEMPLATES = [
  {
    key: "solar-equipment-3-milestone",
    name: "Solar equipment procurement — 3 milestones",
    description: "Dispatch 30% · Delivery acceptance 50% · Installation verification 20%",
    obligations: [
      { key: "M1_DISPATCH", title: "Verified dispatch from supplier facility", share: "30%", dependsOn: "—", evidence: "Attestation, serials" },
      { key: "M2_DELIVERY", title: "Delivery accepted at site", share: "50%", dependsOn: "M1_DISPATCH", evidence: "Attestation, acceptance" },
      { key: "M3_INSTALL", title: "Installation verified", share: "20%", dependsOn: "M2_DELIVERY", evidence: "Inspection, declaration" },
    ],
  },
  {
    key: "services-2-milestone",
    name: "Professional services — 2 milestones",
    description: "Kickoff completion 40% · Final acceptance 60%",
    obligations: [
      { key: "M1_KICKOFF", title: "Kickoff deliverables accepted", share: "40%", dependsOn: "—", evidence: "Document" },
      { key: "M2_FINAL", title: "Final acceptance", share: "60%", dependsOn: "M1_KICKOFF", evidence: "Document, acceptance" },
    ],
  },
] as const;

export default function TemplatesPage() {
  return (
    <div>
      <PageHeader
        glyph="agreement"
        breadcrumb="Agreements"
        title="Agreement Templates"
        subtitle="Reusable obligation scaffolds — opening one pre-fills the Agreement Studio; allocations, evidence and parties stay editable"
      />
      <div className="flex flex-col gap-4">
        {TEMPLATES.map((t, i) => (
          <Rise key={t.key} i={i}>
            <Panel
              title={t.name}
              subtitle={t.description}
              glyph="agreement"
              actions={
                <Link href={`/agreements/studio?template=${t.key}`}>
                  <Button size="sm" variant="gold" glyph="plus">Use template</Button>
                </Link>
              }
            >
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Key</th>
                      <th>Obligation</th>
                      <th>Share</th>
                      <th>Depends on</th>
                      <th>Evidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {t.obligations.map((o) => (
                      <tr key={o.key}>
                        <td className="mono text-[12px]">{o.key}</td>
                        <td>{o.title}</td>
                        <td className="tabular">{o.share}</td>
                        <td className="mono text-[12px]">{o.dependsOn}</td>
                        <td>
                          <span className="inline-flex items-center gap-1.5">
                            <Glyph name="evidence" size={13} /> {o.evidence}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          </Rise>
        ))}
      </div>
    </div>
  );
}
