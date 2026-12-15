import { route } from "@/server/api";
import { NextResponse } from "next/server";
import { prisma } from "@/server/db";

// Server-Sent Events stream — live domain events for the workspace activity
// ticker. Same-origin, port-3000 friendly. Emits new events since last cursor,
// plus a heartbeat every 15s so gateways keep the connection open.
export const GET = route(async (ctx) => {
  const orgId = ctx.orgId;
  const url = new URL(ctx.req.url);
  let cursor = url.searchParams.get("cursor") ?? "";

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // stream closed — cleanup happens in cancel()
        }
      };

      const poll = async () => {
        try {
          const events = await prisma.domainEvent.findMany({
            where: { orgId, ...(cursor ? { id: { gt: cursor } } : {}) },
            orderBy: { id: "asc" },
            take: 12,
          });
          if (events.length > 0) {
            cursor = events[events.length - 1].id;
            for (const e of events) {
              send("activity", {
                id: e.id,
                topic: e.topic,
                aggregateType: e.aggregateType,
                aggregateId: e.aggregateId,
                payload: JSON.parse(e.payload || "{}"),
                createdAt: e.createdAt,
              });
            }
          }
        } catch {
          // transient DB hiccup — keep the stream alive, next tick retries
        }
      };

      send("open", { ok: true, cursor });
      await poll();
      pollTimer = setInterval(poll, 3000);
      timer = setInterval(() => send("heartbeat", { at: Date.now() }), 15000);
    },
    cancel() {
      if (timer) clearInterval(timer);
      if (pollTimer) clearInterval(pollTimer);
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}, { rateLimit: { limit: 30, windowMs: 60000 } });
