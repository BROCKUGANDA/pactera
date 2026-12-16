// PACTERRA RBAC — role → permission matrix.
// Permissions are fine-grained capability strings; roles are coarse assignments.
// Tenant isolation is enforced separately (every query must be org-scoped) —
// a permission never grants cross-tenant access.

export const ROLES = ["OWNER", "ADMIN", "BUYER", "SUPPLIER", "VERIFIER", "AGENT", "DEVELOPER"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "org.read",
  "org.admin",
  "org.member.invite",
  "org.member.manage",
  "audit.read",
  "procurement.read",
  "procurement.write",
  "quote.submit",
  "quote.evaluate",
  "agreement.read",
  "agreement.write",
  "agreement.accept",
  "evidence.submit",
  "evidence.verify",
  "evidence.challenge",
  "settlement.read",
  "settlement.fund",
  "settlement.release",
  "settlement.refund",
  "settlement.approve",
  "dispute.open",
  "dispute.resolve",
  "agent.read",
  "agent.admin",
  "treasury.read",
  "treasury.admin",
  "network.admin",
  "intelligence.read",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const MATRIX: Record<Role, readonly Permission[]> = {
  OWNER: PERMISSIONS,
  ADMIN: PERMISSIONS.filter((p) => p !== "org.member.invite"),
  BUYER: [
    "org.read", "procurement.read", "procurement.write", "quote.evaluate",
    "agreement.read", "agreement.write", "agreement.accept",
    "evidence.submit", "evidence.verify", "evidence.challenge",
    "settlement.read", "settlement.fund", "settlement.release",
    "dispute.open", "dispute.resolve", "agent.read", "treasury.read", "intelligence.read",
  ],
  SUPPLIER: [
    "org.read", "procurement.read", "quote.submit",
    "agreement.read", "agreement.accept",
    "evidence.submit", "settlement.read", "treasury.read", "intelligence.read",
    "dispute.open",
  ],
  VERIFIER: [
    "org.read", "procurement.read", "agreement.read",
    "evidence.submit", "evidence.verify", "evidence.challenge",
    "settlement.read", "intelligence.read", "dispute.resolve",
  ],
  AGENT: ["org.read", "procurement.read", "quote.submit", "quote.evaluate", "agreement.read", "agreement.write", "settlement.read"],
  DEVELOPER: ["org.read", "network.admin", "procurement.read", "agreement.read", "settlement.read", "intelligence.read"],
};

/** Rank for requiredRole satisfaction (approvals): OWNER > ADMIN > BUYER. */
export const ROLE_RANK: Partial<Record<Role, number>> = { OWNER: 3, ADMIN: 2, BUYER: 1 };

export function roleSatisfies(role: Role, requiredRole: string): boolean {
  const need = ROLE_RANK[requiredRole as Role];
  const have = ROLE_RANK[role];
  return need !== undefined && have !== undefined && have >= need;
}

export function permissionsFor(role: Role): readonly Permission[] {
  return MATRIX[role] ?? [];
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return MATRIX[role]?.includes(permission) ?? false;
}

export function assertPermission(role: Role, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    const err = new Error(`Role ${role} lacks permission ${permission}`);
    (err as unknown as { code: string }).code = "FORBIDDEN";
    throw err;
  }
}

// Actor types for authorization decisions — agent intelligence is separate from
// financial authority: agents can only act within an explicit policy grant.
export type ActorType = "USER" | "AGENT" | "SYSTEM";

export interface Actor {
  type: ActorType;
  id: string;
  orgId: string;
  role?: Role;
  agentId?: string;
}
