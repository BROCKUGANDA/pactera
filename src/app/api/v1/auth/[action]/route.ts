import { NextRequest, NextResponse } from "next/server";
import { route, sessionCookie } from "@/server/api";
import { signUp, signIn, switchOrg, acceptInvite } from "@/server/domains/organization";
import {
  passkeyRegistrationOptions,
  verifyPasskeyRegistration,
  passkeyLoginOptions,
  verifyPasskeyLogin,
} from "@/server/domains/passkeys";
import type {
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import { destroySession, SESSION_COOKIE } from "@/server/auth";
import { SignUpSchema, SignInSchema } from "@/server/domains/organization";
import { AppError } from "@/server/errors";
import { z } from "zod";

export const POST = route(
  async (ctx) => {
    const action = ctx.params.action;

    if (action === "signup") {
      const input = await ctx.body(SignUpSchema);
      const result = await signUp(input, ctx.ip);
      const expires = new Date(Date.now() + 14 * 24 * 3600 * 1000);
      const cookie = sessionCookie(result.token, expires);
      const res = NextResponse.json({ data: { userId: result.userId, orgId: result.orgId } });
      res.cookies.set(cookie.name, cookie.value, cookie.options);
      return res;
    }

    if (action === "signin") {
      const input = await ctx.body(SignInSchema);
      const result = await signIn(input, ctx.ip);
      const expires = new Date(Date.now() + 14 * 24 * 3600 * 1000);
      const cookie = sessionCookie(result.token, expires);
      const res = NextResponse.json({ data: { userId: result.userId } });
      res.cookies.set(cookie.name, cookie.value, cookie.options);
      return res;
    }

    if (action === "signout") {
      await destroySession(ctx.req.cookies.get(SESSION_COOKIE)?.value);
      const res = NextResponse.json({ data: { ok: true } });
      const cleared = sessionCookie("", new Date(0));
      res.cookies.set(cleared.name, "", { ...cleared.options, expires: new Date(0) });
      return res;
    }

    if (action === "accept-invite") {
      const input = await ctx.body(
        z.object({
          token: z.string().min(10),
          password: z.string().min(10, "Password must be at least 10 characters"),
          name: z.string().min(2).max(100).optional(),
        })
      );
      const result = await acceptInvite(input, ctx.ip);
      const expires = new Date(Date.now() + 14 * 24 * 3600 * 1000);
      const cookie = sessionCookie(result.token, expires);
      const res = NextResponse.json({ data: { userId: result.userId, orgId: result.orgId } });
      res.cookies.set(cookie.name, cookie.value, cookie.options);
      return res;
    }

    if (action === "switch-org") {
      if (!ctx.session) throw new AppError("UNAUTHENTICATED", "Sign in required");
      const { orgId } = await ctx.body(z.object({ orgId: z.string() }));
      await switchOrg(ctx.session.sessionId, orgId, ctx.session.userId);
      return { switched: orgId };
    }

    if (action === "passkey-register-options") {
      if (!ctx.session) throw new AppError("UNAUTHENTICATED", "Sign in required");
      return passkeyRegistrationOptions(ctx.session.userId);
    }

    if (action === "passkey-register-verify") {
      if (!ctx.session) throw new AppError("UNAUTHENTICATED", "Sign in required");
      const input = await ctx.body(
        z.object({ challengeId: z.string().min(10), response: z.record(z.string(), z.unknown()) })
      );
      // Shape is fully validated by verifyRegistrationResponse server-side.
      const responseBody: RegistrationResponseJSON = input.response as unknown as RegistrationResponseJSON;
      const verified = await verifyPasskeyRegistration(ctx.session.userId, input.challengeId, responseBody);
      const { notifyUser } = await import("@/server/email/dispatch");
      void notifyUser(ctx.session.userId, "auth.passkey_added", {
        when: new Date().toISOString().slice(0, 16).replace("T", " "),
      }, ctx.session.activeOrgId);
      return verified;
    }

    if (action === "passkey-login-options") {
      return passkeyLoginOptions();
    }

    if (action === "passkey-login-verify") {
      const input = await ctx.body(
        z.object({ challengeId: z.string().min(10), response: z.record(z.string(), z.unknown()) })
      );
      const responseBody: AuthenticationResponseJSON = input.response as unknown as AuthenticationResponseJSON;
      const result = await verifyPasskeyLogin(input.challengeId, responseBody);
      const expires = new Date(Date.now() + 14 * 24 * 3600 * 1000);
      const cookie = sessionCookie(result.token, expires);
      const res = NextResponse.json({ data: { userId: result.userId } });
      res.cookies.set(cookie.name, cookie.value, cookie.options);
      return res;
    }

    throw new AppError("NOT_FOUND", `Unknown auth action ${action}`);
  },
  { auth: "optional", rateLimit: { limit: 20, windowMs: 60000 } }
);
