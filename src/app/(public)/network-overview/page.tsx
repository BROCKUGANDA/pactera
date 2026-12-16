import { Panel, Rise } from "@/components/ui";

const SURFACES = [
  { name: "Settlement rails", detail: "Soroban Escrow Vault releases milestone funds only under single-use policy authorizations; a labelled native testnet rail remains for comparison. Fees are disclosed before every irreversible transaction." },
  { name: "Proof Network", detail: "Evidence bundles with SHA-256 integrity anchors and issuer signatures, mirrored to the on-chain Evidence Registry when the Soroban rail is active." },
  { name: "Agent payments", detail: "x402 for one-off paid services and MPP Charge for metered calls, served by the paid-API sidecar and gated by AgentOS budgets. An HTTP payment receipt is never treated as proof of physical fulfilment." },
  { name: "Developer surface", detail: "REST API v1 with API-key scopes, HMAC-signed webhooks, and CSV ledger exports in minor units. See the Developers page for the endpoint catalogue." },
  { name: "Live status", detail: "Platform health (Horizon, Soroban RPC, Friendbot probes with latency) is published at /api/v1/public/health — no authenticated session required." },
];

export default function NetworkPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-5 lg:px-8 py-12">
      <p className="text-[11px] tracking-[0.16em] uppercase text-[#E88A5C] font-semibold mb-3">Network</p>
      <h1 className="font-display text-[34px] leading-tight font-semibold text-[#F5F2E8] mb-4">
        One network for agreements, proof and settlement
      </h1>
      <p className="text-[15px] text-[#C8CCBB] max-w-3xl mb-10">
        Buyers, suppliers, independent verifiers and policy-bound agents meet around programmable commercial
        agreements on Stellar testnet. Every surface below is live in this deployment — declared-only adapters
        are labelled as such, never simulated.
      </p>
      <div className="grid md:grid-cols-2 gap-4">
        {SURFACES.map((s, i) => (
          <Rise key={s.name} i={i}>
            <Panel title={s.name} glyph="network">
              <p className="text-[13px] text-[#C8CCBB]">{s.detail}</p>
            </Panel>
          </Rise>
        ))}
      </div>
    </main>
  );
}
