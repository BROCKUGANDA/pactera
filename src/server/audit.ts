import { prisma } from "@/server/db";
import { auditChainHash } from "@/server/crypto";
import { sha256Hex } from "@/server/crypto";
import type { Actor } from "@/server/rbac";

export interface AuditInput {
  orgId?: string | null;
  actor: Actor;
  action: string;
  resourceType: string;
  resourceId?: string;
  before?: unknown;
  after?: unknown;
  ip?: string;
}

/**
 * Append an entry to the tamper-evident audit chain.
 * Each row commits to the previous row's hash; verification walks the chain.
 * Secrets must never be passed in before/after — callers validate upstream.
 */
export async function audit(input: AuditInput): Promise<void> {
  const last = await prisma.auditLog.findFirst({ orderBy: { seq: "desc" }, select: { seq: true, hash: true } });
  const before = safeJson(input.before);
  const after = safeJson(input.after);
  const provisional = {
    seq: (last?.seq ?? 0) + 1,
    actorType: input.actor.type,
    actorId: input.actor.id,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? "",
    after,
    prevHash: last?.hash ?? "",
  };
  const hash = auditChainHash(provisional);
  await prisma.auditLog.create({
    data: {
      seq: provisional.seq,
      orgId: input.orgId ?? null,
      actorType: provisional.actorType,
      actorId: provisional.actorId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: provisional.resourceId,
      before,
      after,
      ip: input.ip ?? "",
      prevHash: provisional.prevHash,
      hash,
    },
  });
}

/** Verify the audit chain integrity; returns first broken sequence or null when intact. */
export async function verifyAuditChain(): Promise<{ intact: boolean; brokenAtSeq?: number; checked: number }> {
  const rows = await prisma.auditLog.findMany({ orderBy: { seq: "asc" } });
  let prevHash = "";
  for (const r of rows) {
    const expected = auditChainHash({
      seq: r.seq,
      actorType: r.actorType,
      actorId: r.actorId,
      action: r.action,
      resourceType: r.resourceType,
      resourceId: r.resourceId,
      after: r.after,
      prevHash,
    });
    if (expected !== r.hash || r.prevHash !== prevHash) {
      return { intact: false, brokenAtSeq: r.seq, checked: rows.length };
    }
    prevHash = r.hash;
  }
  return { intact: true, checked: rows.length };
}

export function contentFingerprint(payload: unknown): string {
  return sha256Hex(canonicalJson(payload));
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

function safeJson(v: unknown): string {
  try {
    return canonicalJson(v ?? {});
  } catch {
    return "{}";
  }
}
