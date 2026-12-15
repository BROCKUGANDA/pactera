import { NextRequest, NextResponse } from "next/server";
import { route, sessionCookie } from "@/server/api";
import { signUp, signIn } from "@/server/domains/organization";
import { destroySession } from "@/server/auth";
import { prisma } from "@/server/db";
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
      await destroySession(ctx.req.cookies.get("pacterra_session")?.value);
      const res = NextResponse.json({ data: { ok: true } });
      res.cookies.set("pacterra_session", "", { httpOnly: true, path: "/", expires: new Date(0) });
      return res;
    }

    if (action === "switch-org") {
      if (!ctx.session) throw new AppError("UNAUTHENTICATED", "Sign in required");
      const { orgId } = await ctx.body(z.object({ orgId: z.string() }));
      await prisma.session.update({
        where: { id: ctx.session.sessionId },
        data: { activeOrgId: orgId },
      });
      return { switched: orgId };
    }

    throw new AppError("NOT_FOUND", `Unknown auth action ${action}`);
  },
  { auth: "optional", rateLimit: { limit: 20, windowMs: 60000 } }
);
