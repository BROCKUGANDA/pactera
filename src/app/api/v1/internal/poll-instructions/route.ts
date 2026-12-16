import { route } from "@/server/api";
import { prisma } from "@/server/db";
import { pollInstructionConfirmation } from "@/server/domains/settlement";
import { env } from "@/server/config";
import { AppError } from "@/server/errors";
import { timingSafeEqual } from "node:crypto";
import type { Actor } from "@/server/rbac";

/**
 * Worker tick: observe every in-flight instruction's transaction and
 * finalize those the chain has confirmed. Worker-token authenticated
 * (same guard as webhook dispatch); never re-submits anything.
 */
export const POST = route(
  async (ctx) => {
    const provided = ctx.req.headers.get("x-worker-token") ?? "";
    const expected = Buffer.from(env.WORKER_TOKEN);
    const given = Buffer.from(provided);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new AppError("UNAUTHENTICATED", "Invalid worker token");
    }
    const inFlight = await prisma.paymentInstruction.findMany({
      where: { status: { in: ["SUBMITTED", "PENDING"] } },
      orderBy: { createdAt: "asc" },
      take: 50,
      select: { id: true, orgId: true },
    });
    const systemActor: Actor = { type: "SYSTEM", id: "settlement-poller", orgId: "" };
    let confirmed = 0;
    let stillPending = 0;
    let errors = 0;
    for (const instr of inFlight) {
      try {
        const result = await pollInstructionConfirmation(instr.id, { ...systemActor, orgId: instr.orgId });
        if (result.status === "CONFIRMED") confirmed++;
        else stillPending++;
      } catch {
        errors++;
      }
    }
    return { checked: inFlight.length, confirmed, stillPending, errors };
  },
  { auth: "optional", rateLimit: { limit: 30, windowMs: 60000 } }
);
