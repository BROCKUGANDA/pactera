import { prisma } from "@/server/db";
import { auditChainHash } from "@/server/crypto";
import { sha256Hex } from "@/server/crypto";
import type { Actor } from "@/server/rbac";
import type { Prisma } from "@prisma/client";

export interface AuditInput {
  orgId?: string | null;
  actor: Actor;
  action: string;
  resourceType: string;
  resourceId?: string;
  before?: unknown;
  after?: unknown;
  ip?: string;
  /** When set, the audit row commits inside the caller's transaction (money paths). */
  tx?: Prisma.TransactionClient;
}

/**
 * Append an entry to the tamper-evident audit chain.
 * Each row commits to the previous row's hash; verification walks the chain.
 * Secrets must never be passed in before/after — callers validate upstream.
 */
// In-process append serialization: seq allocation is read-then-write, so
// concurrent appends in this process queue instead of colliding on @unique(seq).
// Cross-process deployments still rely on the P2002 retry below.
let auditQueue: Promise<void> = Promise.resolve();

export async function audit(input: AuditInput): Promise<void> {
  const run = auditQueue.then(() => appendAudit(input));
  auditQueue = run.catch(() => undefined);
  return run;
}

async function appendAudit(input: AuditInput): Promise<void> {
  const client = input.tx ?? prisma;
  const before = safeJson(input.before);
  const after = safeJson(input.after);
  const orgId = input.orgId ?? null;
  const ip = input.ip ?? "";
  // seq allocation races under concurrency (@unique): retry with a fresh read.
  // Inside a caller transaction the retry loop still applies (SQLite serializes writers).
  for (let attempt = 0; attempt < 10; attempt++) {
    const last = await client.auditLog.findFirst({ orderBy: { seq: "desc" }, select: { seq: true, hash: true } });
    const createdAt = new Date();
    const provisional = {
      seq: (last?.seq ?? 0) + 1,
      actorType: input.actor.type,
      actorId: input.actor.id,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? "",
      orgId,
      before,
      after,
      ip,
      createdAt,
      prevHash: last?.hash ?? "",
    };
    const hash = auditChainHash(provisional);
    try {
      await client.auditLog.create({
        data: {
          seq: provisional.seq,
          orgId,
          actorType: provisional.actorType,
          actorId: provisional.actorId,
          action: input.action,
          resourceType: provisional.resourceType,
          resourceId: provisional.resourceId,
          before,
          after,
          ip,
          createdAt,
          prevHash: provisional.prevHash,
          hash,
        },
      });
      return;
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err ? String(err.code) : undefined;
      if (code !== "P2002" || attempt === 9) throw err;
    }
  }
}

/**
 * Verify the audit chain integrity in bounded batches (500 rows/cursor page —
 * never loads the whole table). When orgId is given, `checked` counts only that
 * org's rows and `brokenAtSeq` is reported only for breaks at org rows, while
 * the full chain is still walked internally (prevHash linkage is global).
 */
export async function verifyAuditChain(orgId?: string): Promise<{ intact: boolean; brokenAtSeq?: number; checked: number }> {
  let prevHash = "";
  let checked = 0;
  let cursorSeq = 0;
  for (;;) {
    const rows = await prisma.auditLog.findMany({
      where: { seq: { gt: cursorSeq } },
      orderBy: { seq: "asc" },
      take: 500,
    });
    if (rows.length === 0) break;
    for (const r of rows) {
      const expected = auditChainHash({
        seq: r.seq,
        actorType: r.actorType,
        actorId: r.actorId,
        action: r.action,
        resourceType: r.resourceType,
        resourceId: r.resourceId,
        orgId: r.orgId,
        before: r.before,
        after: r.after,
        ip: r.ip,
        createdAt: r.createdAt,
        prevHash,
      });
      const belongsToOrg = !orgId || r.orgId === orgId;
      if (belongsToOrg) checked++;
      if (expected !== r.hash || r.prevHash !== prevHash) {
        return belongsToOrg
          ? { intact: false, brokenAtSeq: r.seq, checked }
          : { intact: false, checked };
      }
      prevHash = r.hash;
      cursorSeq = r.seq;
    }
    if (rows.length < 500) break;
  }
  return { intact: true, checked };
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
