"use client";

import React, { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import { Button, Field, Input, Select, ErrorNote, Rise } from "@/components/ui";
import { PacterraMark, PacterraWordmark, Glyph } from "@/components/glyphs";
import { feedbackTone, haptic } from "@/lib/stores";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";

export function AuthForm({ mode }: { mode: "signin" | "signup" }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextRaw = searchParams.get("next") ?? "";
  const nextPath = nextRaw.startsWith("/") && !nextRaw.startsWith("//") ? nextRaw : "/command";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    email: "",
    password: "",
    name: "",
    orgName: "",
    orgKind: "BUYER",
    country: "",
  });

  const [passkeySupported] = useState(
    () => typeof window !== "undefined" && "PublicKeyCredential" in window
  );
  const [passkeyLoading, setPasskeyLoading] = useState(false);

  const passkeyLogin = async () => {
    setPasskeyLoading(true);
    setError(null);
    try {
      const { startAuthentication } = await import("@simplewebauthn/browser");
      const begun = await api.post<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string }>(
        "/api/v1/auth/passkey-login-options",
        {}
      );
      const assertion = await startAuthentication({ optionsJSON: begun.options });
      await api.post("/api/v1/auth/passkey-login-verify", { challengeId: begun.challengeId, response: assertion });
      feedbackTone("confirm");
      haptic("success");
      router.push(nextPath);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Passkey sign-in was cancelled or failed");
      haptic("error");
    } finally {
      setPasskeyLoading(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      if (mode === "signup") {
        await api.post("/api/v1/auth/signup", form);
      } else {
        await api.post("/api/v1/auth/signin", { email: form.email, password: form.password });
      }
      feedbackTone("confirm");
      haptic("success");
      router.push(nextPath);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
      haptic("error");
    } finally {
      setLoading(false);
    }
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <Rise className="w-full max-w-md">
        <div className="panel panel-glow p-8">
          <div className="flex items-center gap-3 mb-7">
            <PacterraMark size={36} />
            <div>
              <PacterraWordmark />
              <p className="text-[11px] text-[#6E7A62] tracking-wide mt-0.5">
                {mode === "signin" ? "Operate your commercial infrastructure" : "Register a commercial workspace"}
              </p>
            </div>
          </div>
          <form onSubmit={submit} className="flex flex-col gap-4">
            {mode === "signup" && (
              <>
                <Field label="Your name">
                  <Input required value={form.name} onChange={set("name")} placeholder="Amara Okonkwo" autoComplete="name" />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Organization name">
                    <Input required value={form.orgName} onChange={set("orgName")} placeholder="Helios Grid Ltd" />
                  </Field>
                  <Field label="Workspace type">
                    <Select value={form.orgKind} onChange={set("orgKind")} options={[
                      { value: "BUYER", label: "Buyer" },
                      { value: "SUPPLIER", label: "Supplier" },
                      { value: "VERIFIER", label: "Verifier" },
                    ]} />
                  </Field>
                </div>
                <Field label="Country">
                  <Input value={form.country} onChange={set("country")} placeholder="Kenya" />
                </Field>
              </>
            )}
            <Field label="Email">
              <Input required type="email" value={form.email} onChange={set("email")} placeholder="you@company.com" autoComplete="email" />
            </Field>
            <Field label="Password" hint={mode === "signup" ? "Minimum 10 characters" : undefined}>
              <Input required type="password" value={form.password} onChange={set("password")} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
            </Field>
            {error && <ErrorNote message={error} />}
            <Button type="submit" size="lg" loading={loading} glyph="authorization">
              {mode === "signin" ? "Enter command centre" : "Create workspace"}
            </Button>
            {mode === "signin" && passkeySupported && (
              <Button type="button" variant="ghost" size="lg" loading={passkeyLoading} glyph="lock" onClick={passkeyLogin}>
                Sign in with passkey
              </Button>
            )}
          </form>
          <p className="mt-5 text-[12px] text-[#97A18B] text-center">
            {mode === "signin" ? (
              <>New to PACTERRA? <a href="/signup" className="text-[#E88A5C] hover:underline">Register a workspace</a></>
            ) : (
              <>Already operating? <a href="/signin" className="text-[#E88A5C] hover:underline">Sign in</a></>
            )}
          </p>
        </div>
        <p className="mt-4 text-[10.5px] text-[#6E7A62] text-center flex items-center justify-center gap-1.5">
          <Glyph name="shield" size={12} /> Sessions are httpOnly · passwords hashed · tenant isolation enforced on every query
        </p>
      </Rise>
    </div>
  );
}
