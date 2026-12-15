import Link from "next/link";
import { PacterraMark, Glyph } from "@/components/glyphs";

export const metadata = { title: "Pricing" };

const TIERS = [
  { name: "Operations", price: "0.25%", unit: "of settled value", features: ["Unlimited agreements", "Escrow + milestone settlement", "Proof Network evidence", "Audit trail + receipts", "Stellar testnet + mainnet ready"], cta: "Open a workspace", highlight: false },
  { name: "Business", price: "Contact", unit: "monthly platform subscription", features: ["Everything in Operations", "AgentOS workforce", "Treasury forecasting", "Integration network + webhooks", "Priority verification review"], cta: "Talk to us", highlight: true },
  { name: "Infrastructure", price: "Custom", unit: "license + volume settlement", features: ["White-label settlement network", "Dedicated deployment", "Custom adapters (ERP, logistics)", "Independent security review support"], cta: "Contact", highlight: false },
] as const;

export default function PricingPage() {
  return (
    <div className="min-h-screen">
      <header className="border-b border-[rgba(124,141,176,0.12)]">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center gap-3">
          <Link href="/" className="flex items-center gap-2.5"><PacterraMark size={26} /><span className="font-display font-semibold tracking-[0.22em]">PACTERRA</span></Link>
          <span className="flex-1" />
          <Link href="/signin" className="text-[13px] text-[#B8C4DE]">Sign in</Link>
        </div>
      </header>
      <div className="max-w-6xl mx-auto px-6 py-16">
        <p className="mono text-[11px] tracking-[0.28em] text-[#45E4FF] mb-3">TRANSPARENT COMMERCIAL MODEL</p>
        <h1 className="font-display text-[36px] font-semibold">Every cost is disclosed before the irreversible action</h1>
        <p className="text-[14.5px] text-[#B8C4DE] mt-3 max-w-2xl">
          The settlement fee is shown on every funding instruction and release authorization before you approve. Network
          fees (base fee per Stellar operation) are displayed in the Transaction Inspector. No hidden spreads, no undisclosed
          third-party costs.
        </p>
        <div className="grid md:grid-cols-3 gap-4 mt-12">
          {TIERS.map((t) => (
            <div key={t.name} className={`panel p-6 ${t.highlight ? "border-[rgba(69,228,255,0.4)]" : ""}`}>
              {t.highlight && <span className="chip chip-ready chip-dot mb-3">Most common</span>}
              <p className="font-display text-[18px] font-semibold">{t.name}</p>
              <p className="font-display text-[30px] font-semibold text-grad-ion mt-2">{t.price}</p>
              <p className="text-[12px] text-[#55648A]">{t.unit}</p>
              <ul className="mt-5 flex flex-col gap-2 text-[13px] text-[#B8C4DE]">
                {t.features.map((f) => (
                  <li key={f} className="flex gap-2"><span className="text-[#35C995]"><Glyph name="check" size={14} /></span>{f}</li>
                ))}
              </ul>
              <Link href="/signup" className={`mt-6 block text-center text-[13.5px] font-semibold py-2.5 rounded-[10px] transition-all ${t.highlight ? "text-[#08131C] bg-gradient-to-r from-[#45E4FF] to-[#27D7B0]" : "text-[#B8C4DE] border border-[rgba(124,141,176,0.3)] hover:border-[rgba(69,228,255,0.5)]"}`}>
                {t.cta}
              </Link>
            </div>
          ))}
        </div>
        <p className="text-[11.5px] text-[#55648A] mt-8">
          Current configured settlement fee: 25 basis points (0.25%) of settled value — visible in the system status strip and
          on every instruction. Verification network and AgentOS usage pricing activate with those services.
        </p>
      </div>
    </div>
  );
}
