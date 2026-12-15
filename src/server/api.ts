// API kernel — authentication, authorization, rate limiting, error handling.
// Every handler goes through `route()`: unauthenticated access is rejected,
// tenant isolation is enforced, AppErrors become typed responses with stable
// codes, unexpected errors never leak internals.

import { NextRequest, NextResponse } from "next/server";
import { resolveSession, authorizeForOrg, SessionContext } from "@/server/auth";
import { isAppError, AppError } from "@/server/errors";
import { hasPermission, Role, Permission, Actor } from "@/server/rbac";
import { z } from "zod";
import { randomToken } from "@/server/crypto";

export interface ApiContext {
  req: NextRequest;
  params: Record<string, string>;
  session: SessionContext | null;
  orgId: string;
  actor: Actor;
  role: Role;
  body: <T>(schema: z.ZodType<T>) => Promise<T>;
  ip: string;
  requestId: string;
}

type Handler = (ctx: ApiContext) => Promise<NextResponse | unknown>;

// In-memory sliding-window rate limiter (per process). Production replaces this
// with the Redis token bucket at the gateway; the interface is identical.
const buckets = new Map<string, number[]>();

function rateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    throw new AppError("RATE_LIMITED", `Rate limit exceeded: ${limit} requests per ${windowMs / 1000}s`);
  }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 10000) buckets.clear();
}

function clientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "0.0.0.0"
  );
}

function errorResponse(err: unknown, requestId: string): NextResponse {
  if (isAppError(err)) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message, details: err.details ?? null, requestId } },
      { status: err.status }
    );
  }
  if (err instanceof z.ZodError) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid request payload", details: err.issues, requestId } },
      { status: 400 }
    );
  }
  console.error(`[api:${requestId}]`, err);
  return NextResponse.json(
    { error: { code: "INTERNAL", message: "Internal error — see server logs", requestId } },
    { status: 500 }
  );
}

export interface RouteOptions {
  /** "required" (default) rejects unauthenticated calls; "optional" allows public access. */
  auth?: "required" | "optional";
  permission?: Permission;
  rateLimit?: { limit: number; windowMs: number };
}

export function route(handler: Handler, options: RouteOptions = {}) {
  return async (
    req: NextRequest,
    segment?: { params?: Promise<Record<string, string>> }
  ): Promise<NextResponse> => {
    const requestId = randomToken(8);
    try {
      const ip = clientIp(req);
      const path = new URL(req.url).pathname;
      if (options.rateLimit) rateLimit(`${ip}:${path}`, options.rateLimit.limit, options.rateLimit.windowMs);
      else rateLimit(`global:${ip}`, 900, 60000);

      const params = segment?.params ? await segment.params : {};
      const token = req.cookies.get("pacterra_session")?.value;
      const session = await resolveSession(token);

      if (options.auth !== "optional") {
        if (!session) throw new AppError("UNAUTHENTICATED", "Sign in required");
        const { actor, role } = await authorizeForOrg(session, session.activeOrgId);
        if (options.permission && !hasPermission(role, options.permission)) {
          throw new AppError("FORBIDDEN", `Role ${role} lacks permission ${options.permission}`);
        }
        const ctx: ApiContext = {
          req,
          params,
          session,
          orgId: session.activeOrgId,
          actor,
          role,
          ip,
          requestId,
          body: async <T>(schema: z.ZodType<T>): Promise<T> => {
            let raw: unknown;
            try {
              raw = await req.json();
            } catch {
              throw new AppError("VALIDATION_ERROR", "Request body must be valid JSON");
            }
            return schema.parse(raw);
          },
        };
        const result = await handler(ctx);
        if (result instanceof NextResponse) return result;
        return NextResponse.json({ data: result, requestId });
      }

      const ctx: ApiContext = {
        req,
        params,
        session,
        orgId: session?.activeOrgId ?? "",
        actor: { type: "USER", id: session?.userId ?? "", orgId: session?.activeOrgId ?? "", role: "DEVELOPER" as Role },
        role: "DEVELOPER",
        ip,
        requestId,
        body: async <T>(schema: z.ZodType<T>): Promise<T> => {
          let raw: unknown;
          try {
            raw = await req.json();
          } catch {
            throw new AppError("VALIDATION_ERROR", "Request body must be valid JSON");
          }
          return schema.parse(raw);
        },
      };
      const result = await handler(ctx);
      if (result instanceof NextResponse) return result;
      return NextResponse.json({ data: result, requestId });
    } catch (err) {
      return errorResponse(err, requestId);
    }
  };
}

export function sessionCookie(token: string, expires: Date) {
  return {
    name: "pacterra_session",
    value: token,
    options: {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: process.env.NODE_ENV === "production" && (process.env.APP_URL ?? "").startsWith("https"),
      path: "/",
      expires,
    },
  };
}
