// Document storage adapter: local driver roundtrip, key-traversal rejection,
// signed-URL capability semantics, S3 presign structure, and evidence
// integrity re-verification against stored bytes.

import { describe, expect, it, beforeEach } from "vitest";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  assertSafeKey,
  documentStore,
  resetDocumentStore,
  S3DocumentStore,
  sha256Hex,
  signedDownloadPath,
  verifyDownloadSignature,
} from "@/server/storage/documents";
import { prisma } from "@/server/db";
import { verifyIntegrity, evidenceDocumentUrl } from "@/server/domains/evidence";
import { mkReleaseFixture } from "./fixtures";
import { AppError } from "@/server/errors";

const DOC_ROOT = join(tmpdir(), "pacterra-test-documents");

describe("document store (local driver)", () => {
  beforeEach(async () => {
    resetDocumentStore();
    await rm(DOC_ROOT, { recursive: true, force: true });
  });

  it("stores and retrieves bytes with mime and sha256", async () => {
    const store = documentStore();
    expect(store.kind).toBe("local");
    const bytes = Buffer.from("PACTERRA commercial document payload");
    const stored = await store.put("evidence/org1/abc/invoice.txt", bytes, "text/plain");
    expect(stored.size).toBe(bytes.length);
    expect(stored.sha256).toBe(sha256Hex(bytes));
    expect(await store.exists("evidence/org1/abc/invoice.txt")).toBe(true);
    const read = await store.get("evidence/org1/abc/invoice.txt");
    expect(read.mime).toBe("text/plain");
    expect(read.bytes.equals(bytes)).toBe(true);
  });

  it("rejects traversal, absolute and malformed keys before any I/O", async () => {
    const store = documentStore();
    for (const bad of ["../../etc/passwd", "/etc/passwd", "a//b", "a/../b", "", "a\u0000b"]) {
      expect(() => assertSafeKey(bad)).toThrow();
      await expect(store.put(bad, Buffer.from("x"), "text/plain")).rejects.toThrow();
    }
  });

  it("signed download URLs are expiring capability tokens", async () => {
    const { url } = await documentStore().signedUrl("evidence/o/k/file.pdf", 60);
    const parsed = new URL(url);
    const key = parsed.searchParams.get("key")!;
    const exp = Number(parsed.searchParams.get("exp"));
    const sig = parsed.searchParams.get("sig")!;
    expect(() => verifyDownloadSignature(key, exp, sig)).not.toThrow();
    // Tampering with any component invalidates the capability.
    expect(() => verifyDownloadSignature(key + "x", exp, sig)).toThrow();
    expect(() => verifyDownloadSignature(key, exp + 1, sig)).toThrow();
    expect(() => verifyDownloadSignature(key, exp, "0".repeat(64))).toThrow();
    // Expired links are rejected.
    expect(() => verifyDownloadSignature(key, Math.floor(Date.now() / 1000) - 1, sig)).toThrow(AppError);
  });
});

describe("document store (S3 driver)", () => {
  const store = new S3DocumentStore({
    endpoint: "https://s3.example.com",
    region: "us-east-1",
    bucket: "pacterra-docs",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "secret",
    forcePathStyle: true,
  });

  it("presigns path-style GET URLs deterministically for a fixed clock", async () => {
    const now = new Date("2026-01-02T03:04:05Z");
    const a = await store.signedUrl("evidence/org/key/file.pdf", 300, now);
    const b = await store.signedUrl("evidence/org/key/file.pdf", 300, now);
    expect(a.url).toBe(b.url);
    expect(a.url).toContain("https://s3.example.com/pacterra-docs/evidence/org/key/file.pdf?");
    expect(a.url).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256");
    expect(a.url).toContain("X-Amz-Credential=AKIAEXAMPLE%2F20260102%2Fus-east-1%2Fs3%2Faws4_request");
    expect(a.url).toContain("X-Amz-Expires=300");
    expect(a.url).toMatch(/X-Amz-Signature=[0-9a-f]{64}$/);
    expect(a.store).toBe("s3");
  });
});

describe("evidence document integrity", () => {
  it("re-hashes stored bytes and flags tampering", async () => {
    resetDocumentStore();
    const fx = await mkReleaseFixture({});
    const agreement = await prisma.agreement.findUnique({ where: { id: fx.agreementId } });
    const bytes = Buffer.from("inspection report MIG-2026-1183");
    const key = `evidence/${agreement!.buyerOrgId}/t1/report.txt`;
    await documentStore().put(key, bytes, "text/plain");
    const evidence = await prisma.evidence.create({
      data: {
        obligationId: fx.obligationId,
        kind: "DOCUMENT",
        title: "Inspection report",
        content: "see attached",
        contentHash: sha256Hex("canonical"),
        issuerOrgId: agreement!.supplierOrgId,
        requirementKey: "INSPECTION",
        documentKey: key,
        documentMime: "text/plain",
        documentSize: bytes.length,
        documentHash: sha256Hex(bytes),
      },
    });

    const intact = await verifyIntegrity(evidence.id, fx.creator.org.id);
    expect(intact.document).toMatchObject({ attached: true, bytesValid: true, size: bytes.length });

    // Signed URL is issued for participants and points at the local download route.
    const signed = await evidenceDocumentUrl(evidence.id, fx.creator.org.id);
    expect(signed.url).toContain("/api/v1/documents/download?");
    expect(signed.sha256).toBe(sha256Hex(bytes));

    // Tampered stored bytes are detected (hash mismatch, not silent success).
    await documentStore().put(key, Buffer.from("tampered"), "text/plain");
    const tampered = await verifyIntegrity(evidence.id, fx.creator.org.id);
    expect(tampered.document?.bytesValid).toBe(false);

    // Stranger orgs cannot mint document URLs.
    await expect(evidenceDocumentUrl(evidence.id, "stranger-org")).rejects.toMatchObject({ code: "TENANT_ISOLATION" });

    // Cleanup
    await prisma.evidence.delete({ where: { id: evidence.id } });
    await rm(DOC_ROOT, { recursive: true, force: true });
  });
});
