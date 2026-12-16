"use client";

// Organization invite acceptance — set your password, activate membership,
// land in the workspace. Token arrives via ?token= from the inviting admin.

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api-client";
import { Button, Field, Input, ErrorNote, Rise, Panel } from "@/components/ui";
import { feedbackTone, haptic } from "@/lib/stores";

function InviteForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await api.post("/api/v1/auth/accept-invite", { token, password, name: name || undefined });
      feedbackTone("confirm");
      haptic("success");
      router.push("/command");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invite acceptance failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <Rise className="w-full max-w-md">
        <Panel title="Accept organization invite" glyph="organization" subtitle="Set your password to activate membership">
          {!token ? (
            <ErrorNote message="Missing invite token" detail="Open the acceptance link your organization admin shared with you." />
          ) : (
            <form onSubmit={submit} className="flex flex-col gap-4">
              {error && <ErrorNote message={error} />}
              <Field label="Your name">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Amara Okonkwo" autoComplete="name" />
              </Field>
              <Field label="Password" hint="At least 10 characters.">
                <Input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
              </Field>
              <Button type="submit" loading={loading} glyph="authorization" className="w-full">
                Accept invite &amp; enter workspace
              </Button>
            </form>
          )}
        </Panel>
      </Rise>
    </div>
  );
}

export default function InvitePage() {
  return (
    <Suspense fallback={null}>
      <InviteForm />
    </Suspense>
  );
}
