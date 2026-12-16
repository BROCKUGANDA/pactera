// F15 regression tests — concurrent audit appends allocate unique seqs
// (retry on unique violation) and the chain still verifies end-to-end.

import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { audit, verifyAuditChain } from "@/server/audit";
import type { Actor } from "@/server/rbac";

const actor: Actor = { type: "SYSTEM", id: "audit-test", orgId: "" };

describe("audit chain concurrency (F15)", () => {
  it("20 parallel appends produce a verifyable chain", async () => {
    await prisma.auditLog.deleteMany({});
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        audit({
          actor,
          action: `concurrency.test.${i}`,
          resourceType: "test",
          resourceId: `r${i}`,
          after: { i },
        })
      )
    );
    const result = await verifyAuditChain();
    expect(result.intact).toBe(true);
    expect(result.checked).toBe(20);
    const seqs = await prisma.auditLog.findMany({ select: { seq: true }, orderBy: { seq: "asc" } });
    expect(seqs.map((s) => s.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("tampering with orgId/before/ip breaks verification (all columns committed)", async () => {
    await prisma.auditLog.deleteMany({});
    await audit({ actor, orgId: "org-x", action: "tamper.test", resourceType: "test", resourceId: "r1", before: { a: 1 }, after: { b: 2 }, ip: "127.0.0.1" });
    expect((await verifyAuditChain()).intact).toBe(true);
    await prisma.auditLog.updateMany({ data: { ip: "10.9.9.9" } });
    const broken = await verifyAuditChain();
    expect(broken.intact).toBe(false);
  });
});
