import Link from "next/link";
import { PacterraMark, Glyph } from "@/components/glyphs";

export const metadata = { title: "Developers" };

const ENDPOINTS: [string, string, string][] = [
  ["POST", "/api/v1/auth/signup · signin", "Session authentication (httpOnly cookie)"],
  ["GET", "/api/v1/agreements", "List agreements visible to the active organization"],
  ["POST", "/api/v1/agreements", "Create an agreement with obligations + evidence requirements"],
  ["POST", "/api/v1/agreements/{id}/submit · accept", "Lifecycle transitions"],
  ["POST", "/api/v1/settlement/escrow · fund · execute-fund", "Escrow provisioning and Stellar funding"],
  ["POST", "/api/v1/settlement/eligibility", "Deterministic release eligibility evaluation"],
  ["POST", "/api/v1/settlement/authorize-release · execute-release", "Authorized milestone settlement"],
  ["POST", "/api/v1/evidence", "Submit bundles, review, challenge, correct"],
  ["GET", "/api/v1/evidence/integrity/{id}", "Verify content hash + issuer signature"],
  ["GET", "/api/v1/treasury?view=forecast", "Deterministic cash-flow projection"],
  ["POST", "/api/v1/agents", "Register policy-bound agents"],
  ["POST", "/api/v1/agents/{id}", "Policy simulator (evaluates without executing)"],
  ["GET", "/api/v1/public/health", "Platform + Stellar network status"],
];

export default function DevelopersPage() {
  return (
    <div className="min-h-screen">
      <header className="border-b border-[rgba(151,161,139,0.12)]">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center gap-3">
          <Link href="/" className="flex items-center gap-2.5"><PacterraMark size={26} /><span className="font-display font-semibold tracking-[0.22em]">PACTERRA</span></Link>
          <span className="flex-1" />
          <Link href="/signin" className="text-[13px] text-[#C8CCBB]">Sign in</Link>
        </div>
      </header>
      <div className="max-w-6xl mx-auto px-6 py-16">
        <p className="mono text-[11px] tracking-[0.28em] text-[#E88A5C] mb-3">INTEGRATION NETWORK</p>
        <h1 className="font-display text-[36px] font-semibold">Developer API</h1>
        <p className="text-[14.5px] text-[#C8CCBB] mt-3 max-w-2xl">
          Typed REST API with stable error codes, idempotency keys on every financial instruction, HMAC-signed webhooks and
          scoped API credentials. Server state is the single source of financial truth — the API never trusts client claims.
        </p>

        <div className="panel mt-10 overflow-hidden">
          <table className="data-table">
            <thead><tr><th>Method</th><th>Endpoint</th><th>Purpose</th></tr></thead>
            <tbody>
              {ENDPOINTS.map(([m, p, d]) => (
                <tr key={p + m}>
                  <td><span className={`mono text-[10.5px] px-1.5 py-0.5 rounded ${m === "GET" ? "text-[#82AEDC] bg-[rgba(130,174,220,0.1)]" : "text-[#62C795] bg-[rgba(98,199,149,0.1)]"}`}>{m}</span></td>
                  <td className="mono text-[12px] text-[#F5F2E8]">{p}</td>
                  <td className="text-[12.5px]">{d}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="grid md:grid-cols-3 gap-4 mt-10">
          {[
            { glyph: "lock" as const, t: "Credentials", d: "Create scoped API credentials in Network → API credentials. The secret is shown once and stored hashed. Authenticate with Authorization: Bearer pt_… on machine routes." },
            { glyph: "integration" as const, t: "Webhooks", d: "Register HTTPS endpoints to receive domain events. Verify X-PACTERRA-Signature: t=<ts>,v1=<hmac> computed over <ts>.<body> with your endpoint secret." },
            { glyph: "audit" as const, t: "Idempotency", d: "Financial instructions carry server-generated idempotency keys (fund_<agreement>, release_<obligation>, refund_<scope>) — duplicate submissions can never double-spend." },
          ].map((c) => (
            <div key={c.t} className="panel px-5 py-5">
              <span className="text-[#E88A5C]"><Glyph name={c.glyph} size={20} /></span>
              <p className="font-display text-[15px] font-semibold mt-2.5">{c.t}</p>
              <p className="text-[12.5px] text-[#97A18B] mt-1.5 leading-relaxed">{c.d}</p>
            </div>
          ))}
        </div>

        <div className="panel px-5 py-5 mt-10">
          <p className="field-label">Soroban contract suite</p>
          <p className="text-[13px] text-[#C8CCBB] leading-relaxed">
            Six narrowly-scoped contracts (Agreement Registry, Escrow Vault, Obligation Controller, Evidence Registry,
            Authorization Policy, Fee Router) ship in <code className="mono text-[12px] text-[#82AEDC]">/contracts</code> with
            Rust tests and deployment instructions. The platform's settlement executor adapter activates the Soroban rail
            automatically once the vault contract is deployed and configured.
          </p>
        </div>
      </div>
    </div>
  );
}
