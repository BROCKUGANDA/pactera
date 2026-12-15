import Link from "next/link";
import { PacterraMark, Glyph } from "@/components/glyphs";
import { getLatestLedger } from "@/server/stellar/status";
import { env } from "@/server/config";
import { probeIntegration } from "@/server/domains/network";

export const dynamic = "force-dynamic";

const LAYERS = [
  { n: "01", name: "Commerce Intelligence", detail: "Supplier discovery, RFQs, quotations, comparative analysis, purchase orders", glyph: "procurement" },
  { n: "02", name: "Agreement & Obligation", detail: "Programmable agreements with the Obligation Graph — dependencies, allocations, evidence requirements", glyph: "agreement" },
  { n: "03", name: "Proof & Verification", detail: "Signed attestations, integrity hashes, authorized review, challenges, provenance", glyph: "proof" },
  { n: "04", name: "Programmable Settlement", detail: "Stellar escrow, milestone releases, partial settlement, refunds, reconciliation", glyph: "settlement" },
  { n: "05", name: "Autonomous Agents", detail: "Policy-bound commercial agents — decision-making separated from financial authority", glyph: "agent" },
  { n: "06", name: "Financial Intelligence", detail: "Exposure, reliability, settlement latency — every indicator discloses its methodology", glyph: "intelligence" },
  { n: "07", name: "Integration & Network", detail: "Typed adapters, developer APIs, signed webhooks, health monitoring", glyph: "network" },
] as const;

const PROOF_STEPS = [
  { title: "Agreement", body: "Buyer and supplier define obligations, milestone allocations, dependencies and the evidence each release requires.", glyph: "agreement" },
  { title: "Funding", body: "Escrow is provisioned and funded on Stellar. Funds are locked to the agreement — not to a promise.", glyph: "escrow" },
  { title: "Evidence", body: "The supplier submits a Proof Bundle: signed attestations and documents anchored by SHA-256 hashes.", glyph: "evidence" },
  { title: "Verification", body: "An authorized reviewer verifies or challenges the bundle. Integrity is checked against issuer signatures.", glyph: "verification" },
  { title: "Release", body: "The settlement engine evaluates deterministic eligibility. An authorized release moves the funds on-chain.", glyph: "authorization" },
  { title: "Receipt", body: "Both parties receive an auditable receipt linked to the transaction — the proof-carrying transaction, complete.", glyph: "pulse" },
] as const;

export default async function LandingPage() {
  let ledger: Awaited<ReturnType<typeof getLatestLedger>> = null;
  let horizonStatus = "unknown";
  try {
    ledger = await getLatestLedger();
    horizonStatus = (await probeIntegration("STELLAR_HORIZON", 4000)).status;
  } catch {
    horizonStatus = "degraded";
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-[rgba(151,161,139,0.12)] bg-[rgba(11,14,9,0.85)] backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2.5">
            <PacterraMark size={30} />
            <span className="font-display font-semibold tracking-[0.22em] text-[15px]">PACTERRA</span>
          </Link>
          <nav className="hidden md:flex items-center gap-6 text-[13px] text-[#97A18B]">
            <a href="#layers" className="hover:text-[#F5F2E8] transition-colors">Platform</a>
            <a href="#proof" className="hover:text-[#F5F2E8] transition-colors">Proof-Carrying Transaction</a>
            <a href="/pricing" className="hover:text-[#F5F2E8] transition-colors">Pricing</a>
            <a href="/developers" className="hover:text-[#F5F2E8] transition-colors">Developers</a>
          </nav>
          <span className="flex-1" />
          <span className="hidden sm:flex items-center gap-2 text-[11px] text-[#6E7A62]">
            <span className={`w-1.5 h-1.5 rounded-full ${horizonStatus === "HEALTHY" ? "bg-[#62C795] shadow-[0_0_6px_62C795]" : "bg-[#DFA84E]"}`} />
            {env.STELLAR_NETWORK} {ledger ? `· ledger #${ledger.sequence}` : ""}
          </span>
          <Link href="/signin" className="text-[13px] text-[#C8CCBB] hover:text-[#F5F2E8] transition-colors">Sign in</Link>
          <Link
            href="/signup"
            className="text-[13px] font-semibold text-[#141007] bg-gradient-to-r from-[#E88A5C] to-[#58D9A0] px-4 py-2 rounded-[10px] hover:brightness-110 transition-all"
          >
            Open a workspace
          </Link>
        </div>
      </header>

      <section className="relative overflow-hidden terra-ridge">
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              "radial-gradient(900px 500px at 70% 10%, rgba(180,155,217,0.12), transparent 60%), radial-gradient(700px 500px at 20% 30%, rgba(232,138,92,0.08), transparent 60%)",
          }}
        />
        <div className="max-w-6xl mx-auto px-6 py-24 lg:py-32 relative">
          <p className="mono text-[12px] tracking-[0.3em] text-[#E88A5C] mb-5">PROGRAMMABLE COMMERCE · VERIFIABLE SETTLEMENT</p>
          <h1 className="font-display text-[40px] sm:text-[56px] lg:text-[64px] font-semibold leading-[1.05] tracking-tight max-w-3xl">
            Commerce, proved.
            <br />
            <span className="text-grad-ion">Payments, programmed.</span>
          </h1>
          <p className="mt-6 text-[16px] text-[#C8CCBB] max-w-2xl leading-relaxed">
            PACTERRA connects procurement, commercial agreements, verifiable evidence and conditional settlement into one
            operating system on Stellar. Money moves when the agreed work is <span className="text-[#58D9A0]">verifiably</span> complete —
            and every financial action is authorized, auditable and reconciled with the chain.
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link
              href="/signup"
              className="font-semibold text-[#141007] bg-gradient-to-r from-[#E88A5C] to-[#58D9A0] px-6 py-3 rounded-[12px] hover:brightness-110 transition-all shadow-[0_8px_30px_-10px_rgba(232,138,92,0.6)]"
            >
              Open a commercial workspace
            </Link>
            <Link
              href="/signin"
              className="font-medium text-[#C8CCBB] border border-[rgba(151,161,139,0.3)] px-6 py-3 rounded-[12px] hover:text-[#F5F2E8] hover:border-[rgba(232,138,92,0.5)] transition-all"
            >
              Enter command centre
            </Link>
          </div>
          <div className="mt-16 grid sm:grid-cols-3 gap-4 max-w-3xl">
            {[
              ["Proof-Carrying Transactions", "Agreement, obligations, evidence, authorization and settlement connected as one record."],
              ["Deterministic Eligibility", "Funds release only when explicit conditions verify — never because someone clicked a button."],
              ["Policy-Bound Agents", "AI agents operate inside hard financial boundaries they cannot alter."],
            ].map(([t, d]) => (
              <div key={t} className="panel px-5 py-4">
                <p className="font-display text-[14.5px] font-semibold text-[#F5F2E8]">{t}</p>
                <p className="text-[12.5px] text-[#97A18B] mt-1.5 leading-relaxed">{d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="proof" className="border-t border-[rgba(151,161,139,0.1)]">
        <div className="max-w-6xl mx-auto px-6 py-20">
          <p className="mono text-[11px] tracking-[0.28em] text-[#B49BD9] mb-3">THE CORE CONCEPT</p>
          <h2 className="font-display text-[30px] font-semibold mb-4">The Proof-Carrying Transaction</h2>
          <p className="text-[14.5px] text-[#C8CCBB] max-w-2xl mb-10">
            A payment is not an isolated blockchain operation. It is the final stage of a commercial process — and PACTERRA
            carries every piece of that process with it.
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {PROOF_STEPS.map((s, i) => (
              <div key={s.title} className="panel px-5 py-5 relative">
                <span className="mono text-[10px] text-[#6E7A62] absolute top-4 right-5">{String(i + 1).padStart(2, "0")}</span>
                <span className="text-[#E88A5C]"><Glyph name={s.glyph} size={22} /></span>
                <p className="font-display text-[15px] font-semibold mt-3 text-[#F5F2E8]">{s.title}</p>
                <p className="text-[12.5px] text-[#97A18B] mt-1.5 leading-relaxed">{s.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="layers" className="border-t border-[rgba(151,161,139,0.1)] bg-[rgba(15,19,11,0.4)]">
        <div className="max-w-6xl mx-auto px-6 py-20">
          <p className="mono text-[11px] tracking-[0.28em] text-[#58D9A0] mb-3">SEVEN OPERATING LAYERS</p>
          <h2 className="font-display text-[30px] font-semibold mb-10">One commercial operating system</h2>
          <div className="flex flex-col">
            {LAYERS.map((l) => (
              <div key={l.n} className="flex items-start gap-6 py-4 border-b border-[rgba(151,161,139,0.08)] last:border-0">
                <span className="mono text-[12px] text-[#E88A5C] w-8 pt-1">{l.n}</span>
                <span className="text-[#E88A5C] pt-0.5"><Glyph name={l.glyph} size={20} /></span>
                <div>
                  <p className="font-display text-[16px] font-semibold text-[#F5F2E8]">{l.name}</p>
                  <p className="text-[13px] text-[#97A18B] mt-0.5">{l.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="border-t border-[rgba(151,161,139,0.1)]">
        <div className="max-w-6xl mx-auto px-6 py-14 grid lg:grid-cols-3 gap-8">
          <div>
            <span className="text-[#DCB264]"><Glyph name="shield" size={22} /></span>
            <h3 className="font-display text-[16px] font-semibold mt-2.5">Integrity is not truth</h3>
            <p className="text-[13px] text-[#97A18B] mt-1.5 leading-relaxed">
              A document hash proves the file you see is the file that was anchored. It does not prove the world matches the
              file. Evidence carries accountable issuers and authorized review.
            </p>
          </div>
          <div>
            <span className="text-[#58D9A0]"><Glyph name="lock" size={22} /></span>
            <h3 className="font-display text-[16px] font-semibold mt-2.5">Submission ≠ settlement</h3>
            <p className="text-[13px] text-[#97A18B] mt-1.5 leading-relaxed">
              A transaction submitted to Stellar is pending until Horizon observes it succeed. PACTERRA never marks money as
              moved on submit alone.
            </p>
          </div>
          <div>
            <span className="text-[#B49BD9]"><Glyph name="audit" size={22} /></span>
            <h3 className="font-display text-[16px] font-semibold mt-2.5">Everything is auditable</h3>
            <p className="text-[13px] text-[#97A18B] mt-1.5 leading-relaxed">
              Hash-chained audit records, idempotent instructions, disclosed fees, explicit state machines — the financial
              truth is reconstructable by a third party.
            </p>
          </div>
        </div>
      </section>

      <footer className="border-t border-[rgba(151,161,139,0.1)]">
        <div className="max-w-6xl mx-auto px-6 py-10 flex flex-wrap items-center justify-between gap-4 text-[12px] text-[#6E7A62]">
          <div className="flex items-center gap-2.5">
            <PacterraMark size={22} />
            <span>PACTERRA · programmable commerce and verifiable settlement on {env.STELLAR_NETWORK === "testnet" ? "Stellar testnet" : "Stellar"}</span>
          </div>
          <div className="flex gap-5">
            <a href="/api/v1/public/health" className="hover:text-[#82AEDC]">System status</a>
            <a href="/developers" className="hover:text-[#82AEDC]">Developers</a>
            <a href="/pricing" className="hover:text-[#82AEDC]">Pricing</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
