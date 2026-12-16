"use client";

import { Panel, Button } from "@/components/ui";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="min-h-[60vh] flex items-center justify-center p-6">
      <Panel title="Something went wrong" className="w-[min(92vw,520px)]">
        <p className="text-[13px] text-[#C8CCBB] mb-2">
          This surface failed to load. Your on-chain and ledger records are unaffected.
        </p>
        {error.message && <p className="mono text-[11.5px] text-[#97A18B] mb-4 break-all">{error.message}</p>}
        <Button onClick={reset}>Try again</Button>
      </Panel>
    </main>
  );
}
