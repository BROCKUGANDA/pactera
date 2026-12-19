// API kernel — authentication, authorization, rate limiting, error handling.
// Every handler goes through `route()`: unauthenticated access is rejected,
// tenant isolation is enforced, AppErrors become typed responses with stable
// codes, unexpected errors never leak internals.

import { NextRequest, NextResponse } from "next/server";
import { resolveSession, authorizeForOrg, SessionContext, SESSION_COOKIE } from "@/server/auth";
import { authenticateApiKey } from "@/server/domains/network";
import { env } from "@/server/config";
import { isAppError, AppError } from "@/server/errors";
import { hasPermission, Role, Permission, Actor } from "@/server/rbac";
import { z } from "zod";
import { randomToken } from "@/server/crypto";
import { prisma } from "@/server/db";
import { assertCanWrite } from "@/server/domains/billing";

// Trial/commercialization gate: writes on an expired-trial (or refunded /
// past-due) organization are refused with BILLING_REQUIRED (402). Reads stay
// open; billing and auth paths are exempt so users can always upgrade.
async function assertBillingWritable(orgId: string, path: string, method: string): Promise<void> {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  if (path.startsWith("/api/v1/billing") || path.startsWith("/api/v1/auth")) return;
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { plan: true, subscriptionStatus: true, trialEndsAt: true, currentPeriodEnd: true },
  });
  if (org) assertCanWrite(org);
}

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

// Rate limiting behind an interface: in-memory sliding window by default,
// Redis sorted-set sliding window when REDIS_URL is set (fail-open to memory
// on Redis errors so auth never hard-fails on a cache outage).
interface Limiter {
  consume(key: string, limit: number, windowMs: number): Promise<boolean>;
}

class MemoryLimiter implements Limiter {
  private buckets = new Map<string, number[]>();

  async consume(key: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const hits = (this.buckets.get(key) ?? []).filter((t) => now - t < windowMs);
    if (hits.length >= limit) return false;
    hits.push(now);
    this.buckets.set(key, hits);
    // Evict oldest buckets (never flush everyone — that resets attacker limits too).
    while (this.buckets.size > 10000) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
    return true;
  }
}

interface RedisLikeClient {
  connect(): Promise<unknown>;
  zRemRangeByScore(key: string, min: string, max: string): Promise<unknown>;
  zCard(key: string): Promise<number>;
  zAdd(key: string, score: number, member: string): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
}

class RedisLimiter implements Limiter {
  private clientPromise: Promise<RedisLikeClient | null> | null = null;
  private readonly fallback = new MemoryLimiter();

  constructor(private readonly url: string) {}

  private async client(): Promise<RedisLikeClient | null> {
    this.clientPromise ??= (async () => {
      try {
        // Variable specifier: `redis` is an optional deployment dependency.
        const spec = "redis";
        const mod = (await import(/* webpackIgnore: true */ spec)) as {
          createClient: (opts: { url: string }) => RedisLikeClient & { on?: (e: string, cb: (err: Error) => void) => void };
        };
        const client = mod.createClient({ url: this.url });
        // node-redis surfaces socket errors as 'error' events; an unhandled
        // one would crash the process instead of failing open.
        client.on?.("error", (err) => console.warn("[limiter] Redis client error (failing open):", err.message));
        await client.connect();
        return client;
      } catch (err) {
        console.warn("[limiter] Redis unavailable, falling back to in-memory limiter:", err instanceof Error ? err.message : err);
        return null;
      }
    })();
    const client = await this.clientPromise;
    // Never cache a failed connection forever: clear so the next request retries.
    if (!client) this.clientPromise = null;
    return client;
  }

  async consume(key: string, limit: number, windowMs: number): Promise<boolean> {
    const client = await this.client();
    if (!client) return this.fallback.consume(key, limit, windowMs);
    try {
      const now = Date.now();
      const redisKey = `rl:${key}`;
      await client.zRemRangeByScore(redisKey, "-inf", String(now - windowMs));
      const count = await client.zCard(redisKey);
      if (count >= limit) return false;
      await client.zAdd(redisKey, now, `${now}:${Math.random().toString(36).slice(2)}`);
      await client.expire(redisKey, Math.ceil(windowMs / 1000) + 5);
      return true;
    } catch {
      this.clientPromise = null; // dead connection: reconnect on next request
      return this.fallback.consume(key, limit, windowMs);
    }
  }
}

let activeLimiter: Limiter | null = null;
function limiter(): Limiter {
  activeLimiter ??= env.REDIS_URL ? new RedisLimiter(env.REDIS_URL) : new MemoryLimiter();
  return activeLimiter;
}

async function rateLimit(key: string, limit: number, windowMs: number): Promise<void> {
  const allowed = await limiter().consume(key, limit, windowMs);
  if (!allowed) {
    throw new AppError("RATE_LIMITED", `Rate limit exceeded: ${limit} requests per ${windowMs / 1000}s`);
  }
}

const MAX_BODY_BYTES = 1_000_000;

async function parseJsonBody<T>(req: NextRequest, schema: z.ZodType<T>): Promise<T> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) {
    throw new AppError("PAYLOAD_TOO_LARGE", `Request body exceeds ${MAX_BODY_BYTES} bytes`);
  }
  const text = await req.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    throw new AppError("PAYLOAD_TOO_LARGE", `Request body exceeds ${MAX_BODY_BYTES} bytes`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text || "null");
  } catch {
    throw new AppError("VALIDATION_ERROR", "Request body must be valid JSON");
  }
  return schema.parse(raw);
}

function assertCsrfSafe(req: NextRequest): void {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const origin = req.headers.get("origin");
  if (!origin) return; // non-browser clients carry no Origin; cookie auth still required
  let originHost = "";
  try {
    originHost = new URL(origin).host;
  } catch {
    /* malformed Origin — fall through to fetch-site check below */
  }
  const fetchSite = req.headers.get("sec-fetch-site");
  const allowed =
    originHost === new URL(env.APP_URL).host ||
    originHost === new URL(req.url).host ||
    fetchSite === "same-origin" ||
    fetchSite === "none";
  if (!allowed) {
    throw new AppError("CSRF_REJECTED", "Cross-origin mutation rejected");
  }
}

function clientIp(req: NextRequest): string {
  // x-forwarded-for is attacker-controlled unless a trusted proxy strips/appends it.
  // Only honor it when TRUST_PROXY=true (deployment behind a known proxy).
  if (env.TRUST_PROXY) {
    const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  return (
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-real-ip") ||
    "direct"
  );
}

function errorResponse(err: unknown, requestId: string): NextResponse {
  if (isAppError(err)) {
    // Never echo AppError.details to clients (existence/instruction oracles) — log server-side only.
    console.error(`[api:${requestId}] ${err.code}: ${err.message}`, err.details ?? "");
    return NextResponse.json(
      { error: { code: err.code, message: err.message, requestId } },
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
      if (options.rateLimit) await rateLimit(`${ip}:${path}`, options.rateLimit.limit, options.rateLimit.windowMs);
      else await rateLimit(`global:${ip}`, 900, 60000);

      const params = segment?.params ? await segment.params : {};
      assertCsrfSafe(req);
      const token = req.cookies.get(SESSION_COOKIE)?.value;
      const session = await resolveSession(token);

      // API-key (Bearer pt_…) authentication — scopes are permission strings.
      const authHeader = req.headers.get("authorization");
      const apiKey = authHeader?.startsWith("Bearer pt_") ? await authenticateApiKey(authHeader) : null;
      if (apiKey && options.auth !== "optional") {
        if (options.permission && !apiKey.scopes.includes(options.permission)) {
          throw new AppError("FORBIDDEN", `API key lacks permission ${options.permission}`);
        }
        const ctx: ApiContext = {
          req,
          params,
          session: null,
          orgId: apiKey.orgId,
          actor: { type: "SYSTEM", id: "api-key", orgId: apiKey.orgId, role: "DEVELOPER" },
          role: "DEVELOPER",
          ip,
          requestId,
          body: (schema) => parseJsonBody(req, schema),
        };
        await assertBillingWritable(apiKey.orgId, path, req.method);
        const result = await handler(ctx);
        if (result instanceof NextResponse) return result;
        return NextResponse.json({ data: result, requestId });
      }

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
          body: (schema) => parseJsonBody(req, schema),
        };
        await assertBillingWritable(session.activeOrgId, path, req.method);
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
  const isProd = process.env.NODE_ENV === "production";
  if (isProd && !(process.env.APP_URL ?? "").startsWith("https")) {
    console.warn("[api] APP_URL is not https in production — session cookie will not be Secure-gated by URL; set APP_URL to the https origin");
  }
  return {
    name: SESSION_COOKIE,
    value: token,
    options: {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: isProd,
      path: "/",
      expires,
    },
  };
}
