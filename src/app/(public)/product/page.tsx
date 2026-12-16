import { Panel, Rise } from "@/components/ui";
import { Glyph, type GlyphName } from "@/components/glyphs";

const LAYERS: { glyph: GlyphName; name: string; detail: string }[] = [
  { glyph: "procurement", name: "Commerce Intelligence", detail: "Supplier discovery, RFQs, multi-supplier quotations and comparative award — intent becomes a structured procurement workflow." },
  { glyph: "agreement", name: "Agreement & Obligation", detail: "Programmable agreements with a dependency graph of obligations, evidence requirements, acceptance windows and expiry." },
  { glyph: "proof", name: "Proof & Verification", detail: "Signed evidence bundles, content-hash anchoring, completeness scoring, challenges and independent review." },
  { glyph: "escrow", name: "Programmable Settlement", detail: "Milestone escrow on Stellar: funds release only when authorized evidence satisfies the agreement's own conditions." },
  { glyph: "agent", name: "Autonomous Agents", detail: "Policy-bound procurement and treasury agents with budgets, allowlists and human approval gates — agents can never approve their own work." },
  { glyph: "treasury", name: "Financial Intelligence", detail: "Exposure, settlement history and cash-flow visibility with methodology disclosed — on-chain balances never conflated with projections." },
  { glyph: "network", name: "Integration & Network", detail: "Adapters for payments, ERP, logistics and oracles behind one validated boundary; signed webhooks and API credentials for developers." },
];

export default function ProductPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-5 lg:px-8 py-12">
      <p className="text-[11px] tracking-[0.16em] uppercase text-[#E88A5C] font-semibold mb-3">Product</p>
      <h1 className="font-display text-[34px] leading-tight font-semibold text-[#F5F2E8] mb-4">
        Commerce, proved. Payments, programmed.
      </h1>
      <p className="text-[15px] text-[#C8CCBB] max-w-3xl mb-10">
        PACTERRA turns a commercial agreement into a proof-carrying transaction: every settlement is bound to the
        agreement that created it, the obligations it depends on, the evidence that verified them, the human
        authorization that approved it, and the on-chain receipt that moved the money.
      </p>
      <div className="grid md:grid-cols-2 gap-4">
        {LAYERS.map((l, i) => (
          <Rise key={l.name} i={i}>
            <Panel title={l.name} glyph={l.glyph}>
              <p className="text-[13px] text-[#C8CCBB] flex gap-2.5">
                <span className="text-[#E88A5C] shrink-0 mt-0.5"><Glyph name={l.glyph} size={17} /></span>
                <span>{l.detail}</span>
              </p>
            </Panel>
          </Rise>
        ))}
      </div>
    </main>
  );
}
