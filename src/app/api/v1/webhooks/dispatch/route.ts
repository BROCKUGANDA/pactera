import { route } from "@/server/api";
import { deliverPendingWebhooks } from "@/server/domains/network";

/**
 * Webhook dispatch tick. In production a Temporal/worker schedule hits this
 * (authenticated with a worker token); in the demo it is triggered manually
 * from the Network console or via cron.
 */
export const POST = route(
  async () => {
    return deliverPendingWebhooks(50);
  },
  { auth: "optional", rateLimit: { limit: 30, windowMs: 60000 } }
);
