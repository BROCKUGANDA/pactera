import { Panel, Rise } from "@/components/ui";

const ENDPOINTS: [string, string, string][] = [
  ["GET", "/api/v1/public/health", "Platform status + integration probes (public)"],
  ["GET", "/api/v1/public/suppliers", "Public supplier directory (public)"],
  ["POST", "/api/v1/auth/signup · signin · signout · switch-org", "Session credentials (httpOnly cookie)"],
  ["GET/POST", "/api/v1/procurement", "RFQs, quotations, award, decide, clone, cancel"],
  ["GET/POST", "/api/v1/agreements", "Agreement list + create (Obligation Graph studio)"],
  ["POST", "/api/v1/agreements/{id}/submit|accept|escrow|dispute", "Lifecycle actions with per-action permissions"],
  ["GET/POST", "/api/v1/evidence", "Proof bundles: submit, review, challenge, correct"],
  ["GET", "/api/v1/evidence/integrity/{id}", "Hash + signature integrity verdict"],
  ["POST", "/api/v1/settlement/{escrow|fund|execute-fund|eligibility|authorize-release|execute-release|refund|reconcile}", "Settlement engine (per-action permissions)"],
  ["GET/POST", "/api/v1/approvals", "Human authorization inbox (segregation of duties)"],
  ["GET/POST", "/api/v1/disputes/{open|assign|resolve}", "Scoped dispute workflow"],
  ["GET/POST", "/api/v1/agents", "AgentOS registration, policies, execution log, simulator"],
  ["GET/POST", "/api/v1/treasury (+ schedule, reconciliation views)", "Balances, exposure, forecast, scheduled payments"],
  ["GET", "/api/v1/intelligence", "Indicators with source, freshness and methodology"],
  ["GET/POST", "/api/v1/network", "Adapter registry, API credentials, webhooks"],
  ["GET", "/api/v1/export/{agreements|obligations|instructions|receipts|audit|agents|quotes|scheduled|ledger}", "CSV exports in minor units (per-entity permissions)"],
  ["GET", "/api/v1/search · /api/v1/notifications · /api/v1/events/stream", "Palette search, notification centre, SSE ticker"],
  ["POST", "/api/v1/internal/paid-data", "Paid-API sidecar data bridge (API-key scoped)"],
];

export default function DocsPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-5 lg:px-8 py-12">
      <p className="text-[11px] tracking-[0.16em] uppercase text-[#E88A5C] font-semibold mb-3">Documentation</p>
      <h1 className="font-display text-[34px] leading-tight font-semibold text-[#F5F2E8] mb-4">API reference</h1>
      <p className="text-[15px] text-[#C8CCBB] max-w-3xl mb-10">
        All APIs are tenant-scoped: the server resolves the caller&apos;s organization, enforces role permissions,
        and treats the domain layer — never the browser — as the source of financial truth. A payment is
        CONFIRMED only when the chain observes it; submission alone never marks money as moved.
      </p>
      <Rise>
        <Panel title="REST API v1" glyph="network" flush>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="w-[110px]">Method</th>
                  <th className="w-[38%]">Endpoint</th>
                  <th>Purpose</th>
                </tr>
              </thead>
              <tbody>
                {ENDPOINTS.map(([m, p, d]) => (
                  <tr key={p}>
                    <td className="mono text-[12px] text-[#E88A5C]">{m}</td>
                    <td className="mono text-[12px] break-all">{p}</td>
                    <td>{d}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </Rise>
      <p className="text-[12.5px] text-[#97A18B] mt-6">
        Full contract ABIs, deployment runbook and environment variables live in the repository under{" "}
        <span className="mono">contracts/README.md</span>, <span className="mono">docs/API.md</span> and{" "}
        <span className="mono">docs/ENVIRONMENT.md</span>.
      </p>
    </main>
  );
}
