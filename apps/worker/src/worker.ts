// PACTERRA Temporal worker — registers activities/workflows and ensures the
// DispatchLoop schedule exists. Local dev server: `temporal server start-dev`
// (separate process/download), then `npm --prefix apps/worker run dev`.

import "dotenv/config";
import { NativeConnection, Worker } from "@temporalio/worker";
import { Client, Connection } from "@temporalio/client";
import * as activities from "./activities.js";

const ADDRESS = process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
const TASK_QUEUE = "pacterra-dispatch";

async function main() {
  const connection = await NativeConnection.connect({ address: ADDRESS });
  const worker = await Worker.create({
    connection,
    namespace: "default",
    taskQueue: TASK_QUEUE,
    workflowsPath: new URL("./workflows.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
    activities,
  });

  // Ensure the durable 15s schedule exists (idempotent).
  const clientConnection = await Connection.connect({ address: ADDRESS });
  const client = new Client({ connection: clientConnection, namespace: "default" });
  try {
    await client.schedule.create({
      scheduleId: "pacterra-dispatch-loop",
      spec: { intervals: [{ every: "15s" }] },
      action: {
        type: "startWorkflow",
        workflowType: "DispatchLoop",
        taskQueue: TASK_QUEUE,
      },
    });
    console.log("[worker] created schedule pacterra-dispatch-loop (15s)");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("already exists")) {
      console.log("[worker] schedule pacterra-dispatch-loop already exists");
    } else {
      throw err;
    }
  }

  console.log(`[worker] listening on task queue ${TASK_QUEUE} (temporal ${ADDRESS})`);
  await worker.run();
}

main().catch((err) => {
  console.error("[worker] fatal:", err);
  process.exit(1);
});
