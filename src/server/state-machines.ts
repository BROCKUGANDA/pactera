// ─────────────────────────────────────────────────────────────────────────────
// PACTERRA financial state machines — the single formal source of truth.
//
// For every transition we specify:
//   from, to, authorized actors (roles + agent operation), required evidence,
//   required approval, contract condition (deterministic eligibility check),
//   domain event, failure behaviour and user-visible result.
//
// Enforcement lives in the domain services; this module is the specification
// they are written against and the data the UI renders (Settlement Pulse,
// Transaction Inspector, state chips). Invalid transitions are rejected, never
// coerced. Duplicate financial effects are prevented by idempotency keys and
// by the AUTHORIZED gate — submission alone never marks money as moved.
// ─────────────────────────────────────────────────────────────────────────────

export const AGREEMENT_STATES = [
  "DRAFT", "PENDING_ACCEPTANCE", "ACTIVE", "FUNDED", "SETTLING", "COMPLETED", "EXPIRED", "CANCELLED",
] as const;
export type AgreementState = (typeof AGREEMENT_STATES)[number];

export const OBLIGATION_STATES = [
  "PENDING", "BLOCKED", "READY", "IN_PROGRESS", "EVIDENCE_SUBMITTED", "IN_REVIEW",
  "VERIFIED", "AUTHORIZED", "RELEASED", "DISPUTED", "ON_HOLD", "CANCELLED",
] as const;
export type ObligationState = (typeof OBLIGATION_STATES)[number];

export const EVIDENCE_STATES = ["SUBMITTED", "VERIFIED", "CHALLENGED", "REJECTED", "CORRECTED"] as const;
export type EvidenceState = (typeof EVIDENCE_STATES)[number];

export const PAYMENT_STATES = ["CREATED", "AUTHORIZED", "SUBMITTED", "PENDING", "CONFIRMED", "FAILED", "CANCELLED"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

export const DISPUTE_STATES = ["OPEN", "UNDER_REVIEW", "RESOLVED_RELEASE", "RESOLVED_REFUND", "RESOLVED_PARTIAL", "WITHDRAWN"] as const;
export type DisputeState = (typeof DISPUTE_STATES)[number];

export interface TransitionSpec {
  from: readonly string[];
  to: string;
  /** Roles that may perform the transition. */
  actors: readonly string[];
  /** Deterministic eligibility condition evaluated by the domain service. */
  condition: string;
  /** Evidence requirements that must already be satisfied. */
  requiresEvidence: boolean;
  /** Approval record required before the transition executes. */
  requiresApproval: string | null;
  event: string;
  /** What happens when execution fails after the transition was attempted. */
  failure: "RETRY_SAFE" | "MANUAL_RECOVERY" | "COMPENSATE";
  userVisible: string;
}

export const AGREEMENT_TRANSITIONS: Record<string, TransitionSpec> = {
  submitForAcceptance: {
    from: ["DRAFT"], to: "PENDING_ACCEPTANCE",
    actors: ["OWNER", "ADMIN", "BUYER"],
    condition: "agreement has ≥1 obligation; allocations sum to totalMinor; dependency graph is acyclic",
    requiresEvidence: false, requiresApproval: null,
    event: "agreement.created",
    failure: "RETRY_SAFE",
    userVisible: "Agreement sent to participants for acceptance",
  },
  buyerAccept: {
    from: ["PENDING_ACCEPTANCE"], to: "ACTIVE",
    actors: ["OWNER", "ADMIN", "BUYER"],
    condition: "buyer organization membership matches agreement.buyerOrgId",
    requiresEvidence: false, requiresApproval: null,
    event: "agreement.accepted",
    failure: "RETRY_SAFE",
    userVisible: "Buyer accepted — awaiting supplier acceptance where required",
  },
  supplierAccept: {
    from: ["PENDING_ACCEPTANCE", "ACTIVE"], to: "ACTIVE",
    actors: ["OWNER", "ADMIN", "SUPPLIER"],
    condition: "supplier organization membership matches agreement.supplierOrgId",
    requiresEvidence: false, requiresApproval: null,
    event: "agreement.accepted",
    failure: "RETRY_SAFE",
    userVisible: "Supplier accepted the agreement",
  },
  fund: {
    from: ["ACTIVE"], to: "FUNDED",
    actors: ["OWNER", "ADMIN", "BUYER"],
    condition: "escrow created; funding payment instruction CONFIRMED on-chain; observed amount ≥ allocation total",
    requiresEvidence: false, requiresApproval: "FUNDING",
    event: "agreement.funded",
    failure: "RETRY_SAFE",
    userVisible: "Escrow funded — milestones may now be satisfied and released",
  },
  settle: {
    from: ["FUNDED", "SETTLING"], to: "SETTLING",
    actors: ["SYSTEM"],
    condition: "≥1 obligation reached RELEASED or refund executed",
    requiresEvidence: false, requiresApproval: null,
    event: "settlement.authorized",
    failure: "RETRY_SAFE",
    userVisible: "Settlement activity in progress",
  },
  complete: {
    from: ["FUNDED", "SETTLING"], to: "COMPLETED",
    actors: ["SYSTEM"],
    condition: "all payment obligations RELEASED or CANCELLED; no open disputes; escrow balance settled",
    requiresEvidence: false, requiresApproval: null,
    event: "agreement.completed",
    failure: "RETRY_SAFE",
    userVisible: "Agreement fully settled",
  },
  expire: {
    from: ["DRAFT", "PENDING_ACCEPTANCE", "ACTIVE", "FUNDED"], to: "EXPIRED",
    actors: ["SYSTEM"],
    condition: "expiryAt passed and agreement not COMPLETED",
    requiresEvidence: false, requiresApproval: null,
    event: "agreement.expired",
    failure: "MANUAL_RECOVERY",
    userVisible: "Agreement expired — recovery workflow available for funded agreements",
  },
  cancel: {
    from: ["DRAFT", "PENDING_ACCEPTANCE", "ACTIVE"], to: "CANCELLED",
    actors: ["OWNER", "ADMIN"],
    condition: "no funds in escrow; no RELEASED obligations",
    requiresEvidence: false, requiresApproval: "CANCELLATION",
    event: "agreement.cancelled",
    failure: "MANUAL_RECOVERY",
    userVisible: "Agreement cancelled — unfunded escrow released",
  },
};

export const OBLIGATION_TRANSITIONS: Record<string, TransitionSpec> = {
  ready: {
    from: ["PENDING"], to: "READY",
    actors: ["SYSTEM"],
    condition: "all dependencies have status VERIFIED or RELEASED",
    requiresEvidence: false, requiresApproval: null,
    event: "obligation.state_changed",
    failure: "RETRY_SAFE",
    userVisible: "Obligation ready for fulfilment",
  },
  startWork: {
    from: ["READY"], to: "IN_PROGRESS",
    actors: ["SUPPLIER", "AGENT"],
    condition: "agreement FUNDED",
    requiresEvidence: false, requiresApproval: null,
    event: "obligation.state_changed",
    failure: "RETRY_SAFE",
    userVisible: "Supplier marked work in progress",
  },
  submitEvidence: {
    from: ["READY", "IN_PROGRESS"], to: "EVIDENCE_SUBMITTED",
    actors: ["SUPPLIER", "VERIFIER", "AGENT"],
    condition: "proof bundle submitted covering all required evidence keys",
    requiresEvidence: true, requiresApproval: null,
    event: "evidence.submitted",
    failure: "RETRY_SAFE",
    userVisible: "Evidence submitted — awaiting review",
  },
  beginReview: {
    from: ["EVIDENCE_SUBMITTED"], to: "IN_REVIEW",
    actors: ["BUYER", "VERIFIER", "OWNER", "ADMIN"],
    condition: "bundle completeness = 100",
    requiresEvidence: true, requiresApproval: null,
    event: "obligation.state_changed",
    failure: "RETRY_SAFE",
    userVisible: "Review in progress",
  },
  verify: {
    from: ["IN_REVIEW", "EVIDENCE_SUBMITTED"], to: "VERIFIED",
    actors: ["BUYER", "VERIFIER", "OWNER", "ADMIN"],
    condition: "all evidence VERIFIED and no open challenges",
    requiresEvidence: true, requiresApproval: null,
    event: "evidence.verified",
    failure: "RETRY_SAFE",
    userVisible: "Evidence verified — milestone eligible for settlement",
  },
  authorizeRelease: {
    from: ["VERIFIED"], to: "AUTHORIZED",
    actors: ["OWNER", "ADMIN", "BUYER"],
    condition: "agreement FUNDED; escrow remaining ≥ allocation; dependency gate satisfied; settlement fee computed",
    requiresEvidence: true, requiresApproval: "RELEASE",
    event: "settlement.authorized",
    failure: "RETRY_SAFE",
    userVisible: "Release authorized — settlement transaction prepared",
  },
  release: {
    from: ["AUTHORIZED"], to: "RELEASED",
    actors: ["SYSTEM"],
    condition: "settlement transaction CONFIRMED on-chain with receipt",
    requiresEvidence: false, requiresApproval: null,
    event: "settlement.confirmed",
    failure: "RETRY_SAFE",
    userVisible: "Milestone funds released on Stellar",
  },
  dispute: {
    from: ["EVIDENCE_SUBMITTED", "IN_REVIEW", "VERIFIED", "AUTHORIZED"], to: "DISPUTED",
    actors: ["BUYER", "OWNER", "ADMIN"],
    condition: "dispute opened with reason; only this obligation affected",
    requiresEvidence: false, requiresApproval: null,
    event: "dispute.opened",
    failure: "MANUAL_RECOVERY",
    userVisible: "Dispute opened — milestone funds held",
  },
  hold: {
    from: ["DISPUTED"], to: "ON_HOLD",
    actors: ["VERIFIER", "OWNER", "ADMIN"],
    condition: "dispute UNDER_REVIEW with designated reviewer",
    requiresEvidence: false, requiresApproval: null,
    event: "obligation.state_changed",
    failure: "MANUAL_RECOVERY",
    userVisible: "Milestone under independent review",
  },
  cancel: {
    from: ["PENDING", "BLOCKED", "READY", "IN_PROGRESS"], to: "CANCELLED",
    actors: ["OWNER", "ADMIN"],
    condition: "agreement CANCELLED or amendment removes obligation",
    requiresEvidence: false, requiresApproval: "CANCELLATION",
    event: "obligation.state_changed",
    failure: "MANUAL_RECOVERY",
    userVisible: "Obligation cancelled",
  },
};

export const PAYMENT_TRANSITIONS: Record<string, TransitionSpec> = {
  authorize: {
    from: ["CREATED"], to: "AUTHORIZED",
    actors: ["OWNER", "ADMIN", "BUYER"],
    condition: "approval record APPROVED by authorized human actor; deterministic eligibility check passed",
    requiresEvidence: false, requiresApproval: null, // the authorization IS the approval gate
    event: "settlement.authorized",
    failure: "RETRY_SAFE",
    userVisible: "Payment authorized",
  },
  submit: {
    from: ["AUTHORIZED"], to: "SUBMITTED",
    actors: ["SYSTEM"],
    condition: "executor accepted the transaction envelope; txHash recorded",
    requiresEvidence: false, requiresApproval: null,
    event: "settlement.submitted",
    failure: "RETRY_SAFE", // idempotent resubmission via idempotency key
    userVisible: "Transaction submitted to Stellar",
  },
  confirm: {
    from: ["SUBMITTED", "PENDING"], to: "CONFIRMED",
    actors: ["SYSTEM"],
    condition: "Horizon reports transaction success in an immutable ledger; receipt issued",
    requiresEvidence: false, requiresApproval: null,
    event: "settlement.confirmed",
    failure: "RETRY_SAFE",
    userVisible: "Transaction confirmed on-chain",
  },
  fail: {
    from: ["SUBMITTED", "PENDING"], to: "FAILED",
    actors: ["SYSTEM"],
    condition: "executor or network reported failure; state preserved for recovery",
    requiresEvidence: false, requiresApproval: null,
    event: "settlement.failed",
    failure: "MANUAL_RECOVERY",
    userVisible: "Transaction failed — recoverable, funds not moved",
  },
  cancel: {
    from: ["CREATED", "AUTHORIZED", "FAILED"], to: "CANCELLED",
    actors: ["OWNER", "ADMIN"],
    condition: "not yet SUBMITTED",
    requiresEvidence: false, requiresApproval: null,
    event: "settlement.cancelled",
    failure: "RETRY_SAFE",
    userVisible: "Payment cancelled",
  },
};

export const DISPUTE_TRANSITIONS: Record<string, TransitionSpec> = {
  review: {
    from: ["OPEN"], to: "UNDER_REVIEW",
    actors: ["VERIFIER", "OWNER", "ADMIN"],
    condition: "reviewer assigned and not a party to the disputed evidence",
    requiresEvidence: false, requiresApproval: null,
    event: "dispute.review_started",
    failure: "RETRY_SAFE",
    userVisible: "Independent reviewer assigned",
  },
  resolveRelease: {
    from: ["UNDER_REVIEW"], to: "RESOLVED_RELEASE",
    actors: ["VERIFIER", "OWNER", "ADMIN"],
    condition: "reviewer decision recorded; release resumes under standard authorization gate",
    requiresEvidence: true, requiresApproval: "RELEASE",
    event: "dispute.resolved",
    failure: "RETRY_SAFE",
    userVisible: "Dispute resolved — milestone release may proceed",
  },
  resolveRefund: {
    from: ["UNDER_REVIEW"], to: "RESOLVED_REFUND",
    actors: ["VERIFIER", "OWNER", "ADMIN"],
    condition: "reviewer decision recorded; refund authorized back to buyer",
    requiresEvidence: true, requiresApproval: "REFUND",
    event: "dispute.resolved",
    failure: "RETRY_SAFE",
    userVisible: "Dispute resolved — authorized refund to buyer",
  },
  resolvePartial: {
    from: ["UNDER_REVIEW"], to: "RESOLVED_PARTIAL",
    actors: ["VERIFIER", "OWNER", "ADMIN"],
    condition: "reviewer decision recorded; partial settlement amounts defined",
    requiresEvidence: true, requiresApproval: "RELEASE",
    event: "dispute.resolved",
    failure: "RETRY_SAFE",
    userVisible: "Dispute resolved with partial settlement",
  },
  withdraw: {
    from: ["OPEN", "UNDER_REVIEW"], to: "WITHDRAWN",
    actors: ["BUYER", "OWNER", "ADMIN"],
    condition: "disputing party withdrew; obligation returns to prior evidence state",
    requiresEvidence: false, requiresApproval: null,
    event: "dispute.resolved",
    failure: "RETRY_SAFE",
    userVisible: "Dispute withdrawn",
  },
};

export function describeTransition(machine: Record<string, TransitionSpec>, key: string): TransitionSpec | null {
  return machine[key] ?? null;
}

export function canTransition(machine: Record<string, TransitionSpec>, from: string, key: string): boolean {
  const spec = machine[key];
  return !!spec && spec.from.includes(from);
}
