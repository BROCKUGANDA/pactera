import { route } from "@/server/api";
import { deliverPendingWebhooks } from "@/server/domains/network";
import { env } from "@/server/config";
import { AppError } from "@/server/errors";
import { timingSafeEqual } from "node:crypto";

/**
 * Webhook dispatch tick — worker-authenticated only (x-worker-token).
 * Unauthenticated internet callers can never trigger global delivery.
 */
export const POST = route(
  async (ctx) => {
    const provided = ctx.req.headers.get("x-worker-token") ?? "";
    const expected = Buffer.from(env.WORKER_TOKEN);
    const given = Buffer.from(provided);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new AppError("UNAUTHENTICATED", "Invalid worker token");
    }
    return deliverPendingWebhooks(50);
  },
  { auth: "optional", rateLimit: { limit: 30, windowMs: 60000 } }
);
