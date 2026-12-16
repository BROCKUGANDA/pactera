"use client";

// Network — adapter registry, integration health, API credentials, webhooks
// with HMAC signatures, x402/MPP registration status (honest: declared,
// not configured until wired to a live service).

import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { PageHeader, Panel, Button, StateChip, Skeleton, EmptyState, Field, Input, Dialog, Rise, MonoId, OkNote, ErrorNote } from "@/components/ui";
import { IntegrationHealthMonitor } from "@/components/widgets2";
import { Glyph } from "@/components/glyphs";
import { toast } from "@/components/shell";
import { CopyButton } from "@/components/bits";

interface NetworkData {
  adapters: { key: string; name: string; adapterKind: string; status: string; latencyMs?: number; detail: string; lastCheckedAt?: string }[];
  webhooks: { id: string; url: string; status: string; events: string; failureCount: number; deliveries: { id: string; event: string; status: string; attempts: number; createdAt: string }[] }[];
  credentials: { id: string; name: string; prefix: string; scopes: string; createdAt: string; lastUsedAt?: string }[];
  registry: { key: string; name: string; adapterKind: string; capabilities: string[]; requiredConfig: string[]; configured: boolean }[];
}

export default function NetworkPage() {
  const qc = useQueryClient();
  const [credOpen, setCredOpen] = useState(false);
  const [hookOpen, setHookOpen] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const network = useQuery<NetworkData>({ queryKey: ["network"], queryFn: () => api.get("/api/v1/network") });

  const probe = useMutation({
    mutationFn: () => api.post("/api/v1/network", { action: "probe" }),
    onSuccess: () => { toast("ok", "Health probes complete"); qc.invalidateQueries({ queryKey: ["network"] }); },
    onError: (e) => toast("err", "Probe failed", (e as ApiError).message),
  });

  const revokeCred = useMutation({
    mutationFn: (id: string) => api.post("/api/v1/network", { action: "revoke_credential", id }),
    onSuccess: () => { toast("ok", "Credential revoked", "Calls using it now fail with 401 — audit trail records the revocation."); qc.invalidateQueries({ queryKey: ["network"] }); },
    onError: (e) => toast("err", "Revocation failed", (e as ApiError).message),
  });

  const testHook = useMutation({
    mutationFn: (endpointId: string) => api.post("/api/v1/network", { action: "test_webhook", endpointId }),
    onSuccess: () => { toast("ok", "Test event sent", "Delivery attempts appear under the endpoint within seconds."); qc.invalidateQueries({ queryKey: ["network"] }); },
    onError: (e) => toast("err", "Test failed", (e as ApiError).message),
  });

  return (
    <div>
      <PageHeader
        glyph="network"
        breadcrumb="Extend"
        title="Integration Network"
        subtitle="Adapter registry with health checks, developer credentials and signed webhooks — every external dependency observable and replaceable"
        actions={
          <>
            <Button variant="ghost" glyph="orbit" loading={probe.isPending} onClick={() => probe.mutate()}>Run health probes</Button>
            <Button variant="ghost" glyph="lock" onClick={() => setCredOpen(true)}>New API credential</Button>
            <Button glyph="integration" onClick={() => setHookOpen(true)}>Register webhook</Button>
          </>
        }
      />

      {newSecret && (
        <Rise className="mb-4">
          <div className="rounded-[10px] border border-[rgba(98,199,149,0.3)] bg-[rgba(98,199,149,0.06)] px-4 py-3 flex flex-wrap items-center gap-3">
            <span className="text-[12.5px] text-[#8FDCC0] font-semibold">API credential created — store this secret now:</span>
            <code className="mono text-[12px] text-[#F5F2E8] break-all">{newSecret}</code>
            <CopyButton value={newSecret} label="copy secret" />
          </div>
        </Rise>
      )}

      <div className="grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 flex flex-col gap-4">
          <Panel title="Integration health" glyph="integration" subtitle="Bounded probes with timeout, latency and status history">
            {network.error && <ErrorNote message="Network integrations failed to load" detail={network.error.message} />}
            {network.isLoading ? <Skeleton h={180} /> : <IntegrationHealthMonitor reports={network.data?.adapters ?? []} />}
          </Panel>
          <Panel title="Adapter registry" glyph="audit" subtitle="Capability declarations — what each adapter does and what it requires">
            <div className="flex flex-col gap-2">
              {network.data?.registry.map((r) => (
                <div key={r.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[10px] border border-[rgba(151,161,139,0.12)] px-4 py-3">
                  <span className="text-[13px] text-[#F5F2E8] w-52">{r.name}</span>
                  <span className="mono text-[10.5px] text-[#6E7A62]">{r.adapterKind}</span>
                  <span className={`text-[11px] ${r.configured ? "text-[#62C795]" : "text-[#DFA84E]"}`}>{r.configured ? "configured" : "registered, not configured"}</span>
                  <span className="flex-1" />
                  <span className="flex flex-wrap gap-1.5">
                    {r.capabilities.map((c) => (
                      <span key={c} className="mono text-[10px] px-1.5 py-0.5 rounded border border-[rgba(151,161,139,0.18)] text-[#C8CCBB]">{c}</span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </Panel>
          <Panel title="API credentials" glyph="lock" subtitle="Hashed at rest — the secret is shown once at creation">
            <div className="flex flex-col gap-2">
              {network.data?.credentials.length === 0 && <EmptyState glyph="lock" title="No credentials" detail="Create a credential to call the PACTERRA API from external systems." />}
              {network.data?.credentials.map((c) => (
                <div key={c.id} className="flex items-center justify-between rounded-[10px] border border-[rgba(151,161,139,0.14)] px-4 py-3">
                  <div>
                    <p className="text-[13px] text-[#F5F2E8]">{c.name}</p>
                    <p className="mt-0.5"><MonoId value={c.prefix} display={16} /></p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="mono text-[10.5px] text-[#6E7A62]">{c.scopes}</span>
                    <Button size="sm" variant="danger" glyph="close" loading={revokeCred.isPending} onClick={() => revokeCred.mutate(c.id)}>Revoke</Button>
                  </div>
                </div>
              ))}
            </div>
          </Panel>
        </div>

        <div className="flex flex-col gap-4">
          <Panel title="Webhooks" glyph="integration" subtitle="HMAC-signed (X-PACTERRA-Signature) · retry ≤5 · dead-letter on exhaustion">
            {network.data?.webhooks.length === 0 && <EmptyState glyph="integration" title="No webhooks" detail="Register an HTTPS endpoint to receive signed domain events." />}
            {network.data?.webhooks.map((w) => (
              <div key={w.id} className="rounded-[10px] border border-[rgba(151,161,139,0.14)] px-4 py-3 mb-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[#C8CCBB] mono truncate flex-1">{w.url.replace(/^https:\/\//, "")}</span>
                  <StateChip state={w.status} />
                </div>
                <p className="text-[10.5px] text-[#6E7A62] mt-1">{w.events} · failures {w.failureCount}</p>
                {w.deliveries.slice(0, 3).map((d) => (
                  <p key={d.id} className="text-[10.5px] mt-0.5 flex items-center gap-1.5">
                    <span className={d.status === "DELIVERED" ? "text-[#62C795]" : d.status === "FAILED" ? "text-[#E4656F]" : "text-[#DCB264]"}>
                      <Glyph name={d.status === "DELIVERED" ? "check" : d.status === "FAILED" ? "warning" : "orbit"} size={11} />
                    </span>
                    <span className="mono text-[#97A18B]">{d.event}</span>
                  </p>
                ))}
                <div className="flex gap-1.5 mt-2">
                  <Button size="sm" variant="subtle" glyph="pulse" loading={testHook.isPending} onClick={() => testHook.mutate(w.id)}>Send test event</Button>
                </div>
              </div>
            ))}
            <Button size="sm" variant="ghost" glyph="external" className="mt-1" onClick={() => api.post("/api/v1/webhooks/dispatch").then((r) => toast("ok", `Dispatch tick: ${(r as { delivered: number }).delivered} delivered, ${(r as { failed: number }).failed} failed`))}>
              Run dispatch tick
            </Button>
          </Panel>
          <Panel title="Agent payment rails" glyph="crosschain">
            <div className="flex flex-col gap-2.5 text-[12px]">
              <div className="flex items-center justify-between">
                <span className="text-[#C8CCBB]">x402 — one-off service payments</span>
                <span className="chip chip-muted">declared</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#C8CCBB]">MPP — metered/streaming</span>
                <span className="chip chip-muted">declared</span>
              </div>
              <p className="text-[11px] text-[#6E7A62] leading-relaxed">
                Adapters are registered with capability declarations. They activate when connected to a live service; no simulated
                payment data is presented as real.
              </p>
            </div>
          </Panel>
        </div>
      </div>

      <CredentialDialog open={credOpen} onClose={() => setCredOpen(false)} onSecret={setNewSecret} />
      <WebhookDialog open={hookOpen} onClose={() => setHookOpen(false)} />
    </div>
  );
}

function CredentialDialog({ open, onClose, onSecret }: { open: boolean; onClose: () => void; onSecret: (s: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<{ secret: string }>("/api/v1/network", { action: "create_credential", name, scopes: ["read", "write"] }),
    onSuccess: (r) => { onSecret(r.secret); qc.invalidateQueries({ queryKey: ["network"] }); onClose(); },
    onError: (e) => setError((e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="Create API credential" description="Scoped bearer token for the PACTERRA REST API.">
      <div className="flex flex-col gap-3.5">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ERP integration" /></Field>
        {error && <ErrorNote message="Creation failed" detail={error} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="lock" loading={create.isPending} disabled={!name} onClick={() => create.mutate()}>Create</Button>
        </div>
      </div>
    </Dialog>
  );
}

function WebhookDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<{ secret: string }>("/api/v1/network", { action: "create_webhook", url, events: ["*"] }),
    onSuccess: (r) => { toast("ok", "Webhook registered", `Signing secret: ${r.secret}`); qc.invalidateQueries({ queryKey: ["network"] }); onClose(); },
    onError: (e) => setError((e as ApiError).message),
  });
  return (
    <Dialog open={open} onOpenChange={onClose} title="Register webhook" description="HTTPS endpoint receiving HMAC-signed domain events.">
      <div className="flex flex-col gap-3.5">
        <Field label="Endpoint URL" hint="HTTPS only. Verify the X-PACTERRA-Signature header on receipt.">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://ops.example.com/hooks/pacterra" />
        </Field>
        {error && <ErrorNote message="Registration failed" detail={error} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button glyph="integration" loading={create.isPending} disabled={!url.startsWith("https://")} onClick={() => create.mutate()}>Register</Button>
        </div>
      </div>
    </Dialog>
  );
}
