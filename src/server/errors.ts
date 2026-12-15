export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "TENANT_ISOLATION"
  | "NOT_FOUND"
  | "CONFLICT"
  | "STATE_TRANSITION_INVALID"
  | "POLICY_DENIED"
  | "SETTLEMENT_INELIGIBLE"
  | "INSUFFICIENT_FUNDS"
  | "RATE_LIMITED"
  | "INTEGRATION_UNAVAILABLE"
  | "IDEMPOTENCY_REPLAY"
  | "INTERNAL";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  TENANT_ISOLATION: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  STATE_TRANSITION_INVALID: 409,
  POLICY_DENIED: 403,
  SETTLEMENT_INELIGIBLE: 422,
  INSUFFICIENT_FUNDS: 422,
  RATE_LIMITED: 429,
  IDEMPOTENCY_REPLAY: 409,
  INTEGRATION_UNAVAILABLE: 503,
  INTERNAL: 500,
};

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = "AppError";
  }

  get status(): number {
    return STATUS[this.code];
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}
