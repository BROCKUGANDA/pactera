// Notification centre — notifications are DERIVED from real operational state,
// never fabricated: pending approvals, obligations awaiting review, open
// disputes, agreements nearing expiry, failing webhooks and agent policy
// blocks. Only the per-user "seen" boundary is persisted.
import { prisma } from "@/server/db";

export interface NotificationItem {
  key: string;
  kind: "approval" | "review" | "dispute" | "deadline" | "failure" | "agent";
  severity: "info" | "warning" | "danger";
  title: string;
  detail: string;
  href: string;
  at: string;
}

const DAY_MS = 86_400_000;

export async function listNotifications(orgId: string, userId: string): Promise<{
  items: NotificationItem[];
  unread: number;
  lastReadAt: string;
}> {
  const now = new Date();
  const soon = new Date(now.getTime() + 14 * DAY_MS);
  const dayAgo = new Date(now.getTime() - DAY_MS);

  const [state, approvals, obligations, disputes, expiring, failingWebhooks, blockedExecs] = await Promise.all([
    prisma.notificationState.findUnique({ where: { userId } }),
    prisma.approval.findMany({
      where: { orgId, status: "PENDING" },
      select: { id: true, kind: true, objectRef: true, summary: true, requiredRole: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    prisma.obligation.findMany({
      where: { agreement: { orgId }, status: { in: ["EVIDENCE_SUBMITTED", "IN_REVIEW"] } },
      select: { id: true, key: true, title: true, status: true, agreement: { select: { id: true, reference: true } }, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    prisma.dispute.findMany({
      where: { agreement: { orgId }, status: { in: ["OPEN", "UNDER_REVIEW"] } },
      select: { id: true, reason: true, status: true, openedAt: true, agreement: { select: { id: true, reference: true } } },
      orderBy: { openedAt: "desc" },
      take: 10,
    }),
    prisma.agreement.findMany({
      where: { orgId, status: { in: ["ACTIVE", "FUNDED"] }, expiryAt: { not: null, lte: soon } },
      select: { id: true, reference: true, title: true, expiryAt: true },
      take: 10,
    }),
    prisma.webhookEndpoint.findMany({
      where: { orgId, status: "FAILING" },
      select: { id: true, url: true, failureCount: true },
      take: 5,
    }),
    prisma.agentExecution.findMany({
      where: { agent: { orgId }, status: "BLOCKED_BY_POLICY", createdAt: { gte: dayAgo } },
      select: { id: true, tool: true, createdAt: true, agent: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
      take: 8,
    }),
  ]);

  const items: NotificationItem[] = [
    ...approvals.map((a) => ({
      key: `approval:${a.id}`,
      kind: "approval" as const,
      severity: "warning" as const,
      title: `Approval required · ${a.kind.replaceAll("_", " ").toLowerCase()}`,
      detail: a.summary || `Role ${a.requiredRole} must decide before funds move.`,
      href: "/agents",
      at: a.createdAt.toISOString(),
    })),
    ...obligations.map((o) => ({
      key: `review:${o.id}`,
      kind: "review" as const,
      severity: "info" as const,
      title: `${o.status === "IN_REVIEW" ? "Review pending" : "Evidence submitted"} · ${o.key}`,
      detail: `${o.title} — ${o.agreement.reference}. Verify the bundle to unblock release.`,
      href: `/agreements/${o.agreement.id}`,
      at: o.createdAt.toISOString(),
    })),
    ...disputes.map((d) => ({
      key: `dispute:${d.id}`,
      kind: "dispute" as const,
      severity: "danger" as const,
      title: `Dispute ${d.status === "OPEN" ? "open" : "under review"} · ${d.agreement.reference}`,
      detail: d.reason,
      href: `/agreements/${d.agreement.id}`,
      at: d.openedAt.toISOString(),
    })),
    ...expiring.map((a) => ({
      key: `expiry:${a.id}`,
      kind: "deadline" as const,
      severity: "warning" as const,
      title: `Agreement expires soon · ${a.reference}`,
      detail: `${a.title} — expires ${a.expiryAt?.toISOString().slice(0, 10) ?? "unknown"}. Plan renewal or amendment.`,
      href: `/agreements/${a.id}`,
      at: (a.expiryAt ?? now).toISOString(),
    })),
    ...failingWebhooks.map((w) => ({
      key: `webhook:${w.id}`,
      kind: "failure" as const,
      severity: "warning" as const,
      title: `Webhook failing · ${new URL(w.url).host}`,
      detail: `${w.failureCount} consecutive failed deliveries — deliveries are queued and retried.`,
      href: "/network",
      at: now.toISOString(),
    })),
    ...blockedExecs.map((e) => ({
      key: `agent:${e.id}`,
      kind: "agent" as const,
      severity: "warning" as const,
      title: `Agent blocked by policy · ${e.agent.name}`,
      detail: `${e.tool} was stopped by the permission envelope. Review the policy if this is unexpected.`,
      href: "/agents",
      at: e.createdAt.toISOString(),
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  const lastReadAt = state?.lastReadAt ?? new Date(0);
  const unread = items.filter((i) => new Date(i.at) > lastReadAt).length;

  return { items, unread, lastReadAt: lastReadAt.toISOString() };
}

export async function markAllRead(userId: string): Promise<{ lastReadAt: string }> {
  const now = new Date();
  await prisma.notificationState.upsert({
    where: { userId },
    create: { userId, lastReadAt: now },
    update: { lastReadAt: now },
  });
  return { lastReadAt: now.toISOString() };
}
