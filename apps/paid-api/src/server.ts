// PACTERRA paid-API sidecar — x402 seller + MPP Charge metering on Stellar
// testnet (USDC). Data comes from the main app's API-key-scoped internal
// endpoint; this process never touches the DB or custodial escrow keys.
//
//   GET /paid/supplier-reliability   x402 exact, $0.05 USDC (facilitator-settled)
//   GET /metered/usage-history       MPP Charge, $0.001 USDC (direct SAC transfer)
//   POST /internal/purchase          agent purchase execution (shared-secret guard)
//   GET /.well-known/mpp             discovery document
//   GET /health                      liveness + configuration presence

import "dotenv/config";
import express from "express";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient, type FacilitatorClient } from "@x402/core/server";
import { x402Facilitator } from "@x402/core/facilitator";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { ExactStellarScheme as FacilitatorExactStellarScheme } from "@x402/stellar/exact/facilitator";
import { createEd25519Signer } from "@x402/stellar";
import { Mppx } from "mppx/express";
import { Store } from "mppx/server";
import * as stellarCharge from "@stellar/mpp/charge/server";
import { purchaseX402, purchaseMppCharge } from "./client.js";

const PORT = Number(process.env.PAID_API_PORT ?? "4310");
const NETWORK = (process.env.X402_NETWORK ?? "stellar:testnet") as `${string}:${string}`;
const MAIN_API_URL = (process.env.MAIN_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
const MAIN_API_KEY = process.env.MAIN_API_KEY ?? "";
const INTERNAL_SECRET = process.env.PAID_API_INTERNAL_SECRET ?? "";
const USDC_SAC_TESTNET = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

/** Recover-at-boot recipient resolution (fail-closed per request, never throws). */
function resolveRecipient(): string {
  const raw = (process.env.STELLAR_RECIPIENT ?? "").trim().replace(/['"]/g, "");
  if (!raw) return "";
  if (raw.startsWith("S")) {
    try {
      const pub = Keypair.fromSecret(raw).publicKey();
      console.warn(`[paid-api] STELLAR_RECIPIENT was a secret key — derived public key ${pub.slice(0, 8)}…`);
      return pub;
    } catch {
      console.error("[paid-api] STELLAR_RECIPIENT looks like a secret key but failed to parse — disabling paid routes");
      return "";
    }
  }
  if (!StrKey.isValidEd25519PublicKey(raw)) {
    console.error("[paid-api] STELLAR_RECIPIENT is not a valid Stellar public key — disabling paid routes");
    return "";
  }
  return raw;
}

const PAY_TO = resolveRecipient();

if (!process.env.MPP_SECRET_KEY || process.env.MPP_SECRET_KEY.length < 32) {
  console.error("[paid-api] MPP_SECRET_KEY must be at least 32 bytes (generate: openssl rand -base64 32) — MPP route disabled");
}
const mppSecretKey = process.env.MPP_SECRET_KEY ?? "";
const mppEnabled = mppSecretKey.length >= 32 && !!PAY_TO;

async function fetchPaidData(kind: "supplier-reliability" | "usage-history"): Promise<unknown> {
  const res = await fetch(`${MAIN_API_URL}/api/v1/internal/paid-data`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${MAIN_API_KEY}`,
    },
    body: JSON.stringify({ kind }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`main API paid-data responded ${res.status}`);
  const body = (await res.json()) as { data?: unknown };
  return body.data ?? null;
}

// ── x402 seller ───────────────────────────────────────────────────────────────

const facilitatorUrl = process.env.FACILITATOR_URL ?? "https://x402.org/facilitator";
// Self-facilitation (FACILITATOR_URL=self): in-process verify+settle with a
// dedicated fee-paying account (FACILITATOR_SECRET). Removes the hosted
// facilitator as a runtime dependency; hosted mode remains env-selectable.
const selfFacilitating = facilitatorUrl === "self" && !!process.env.FACILITATOR_SECRET;
// The resource-server middleware speaks the async FacilitatorClient interface;
// the in-process x402Facilitator differs only in its synchronous getSupported().
const facilitator: FacilitatorClient = selfFacilitating
  ? (() => {
      const selfFacilitator = new x402Facilitator().register(
        NETWORK,
        new FacilitatorExactStellarScheme([
          createEd25519Signer(process.env.FACILITATOR_SECRET as string, NETWORK),
        ])
      );
      return {
        verify: (payload, requirements) => selfFacilitator.verify(payload, requirements),
        settle: (payload, requirements) => selfFacilitator.settle(payload, requirements),
        getSupported: async () => {
          const supported = selfFacilitator.getSupported();
          return {
            kinds: supported.kinds.map((k) => ({ ...k, network: k.network as `${string}:${string}` })),
            extensions: supported.extensions,
            signers: supported.signers,
          };
        },
      };
    })()
  : new HTTPFacilitatorClient({
      url: facilitatorUrl,
      ...(process.env.OZ_API_KEY && facilitatorUrl.includes("openzeppelin")
        ? {
            createAuthHeaders: async () => {
              const h = { Authorization: `Bearer ${process.env.OZ_API_KEY}` };
              return { verify: h, settle: h, supported: h };
            },
          }
        : {}),
    });

const paidRoutes = {
  "GET /supplier-reliability": {
    accepts: {
      scheme: "exact",
      price: "$0.05",
      network: NETWORK,
      payTo: PAY_TO,
    },
    description: "PACTERRA supplier reliability summary (platform delivery history, methodology disclosed)",
  },
} as const;

// ── MPP Charge ────────────────────────────────────────────────────────────────

const mppx = mppEnabled
  ? Mppx.create({
      secretKey: mppSecretKey,
      methods: [
        stellarCharge.charge({
          recipient: PAY_TO,
          currency: USDC_SAC_TESTNET,
          network: "stellar:testnet",
          store: Store.memory(),
        }),
      ],
    })
  : null;

// ── App ───────────────────────────────────────────────────────────────────────

const app = express();
app.use(express.json({ limit: "64kb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "operational", network: NETWORK, x402: !!PAY_TO, mppCharge: mppEnabled, facilitator: selfFacilitating ? "self" : facilitatorUrl });
});

app.get("/.well-known/mpp", (_req, res) => {
  res.json({
    version: "1.0",
    service: "pacterra-paid-api",
    payments: [
      { method: "x402", scheme: "exact", network: NETWORK, price: "$0.05", endpoint: "/paid/supplier-reliability" },
      ...(mppEnabled ? [{ method: "mpp-charge", network: "stellar:testnet", price: "0.001", currency: USDC_SAC_TESTNET, endpoint: "/metered/usage-history" }] : []),
    ],
  });
});

// x402 gate mounted under /paid — every handler there is priced; when the
// recipient is not configured the gate fails closed with 503 (never free).
if (PAY_TO) {
  const resourceServer = new x402ResourceServer(facilitator).register(NETWORK, new ExactStellarScheme());
  app.use("/paid", paymentMiddleware(paidRoutes, resourceServer));
} else {
  app.use("/paid", (_req, res) => {
    res.status(503).json({ error: "x402 payment middleware unavailable — STELLAR_RECIPIENT missing or invalid" });
  });
}

app.get("/paid/supplier-reliability", async (_req, res) => {
  try {
    const data = await fetchPaidData("supplier-reliability");
    res.json({ data, paidVia: "x402" });
  } catch (err) {
    res.status(502).json({ error: "paid data unavailable", detail: err instanceof Error ? err.message : "unknown" });
  }
});

if (mppx) {
  app.get(
    "/metered/usage-history",
    mppx.charge({ amount: "0.001", description: "PACTERRA settlement usage history (latest 20 instructions)" }),
    async (_req, res) => {
      try {
        const data = await fetchPaidData("usage-history");
        res.json({ data, paidVia: "mpp-charge" });
      } catch (err) {
        res.status(502).json({ error: "paid data unavailable", detail: err instanceof Error ? err.message : "unknown" });
      }
    }
  );
} else {
  app.get("/metered/usage-history", (_req, res) => {
    res.status(503).json({ error: "MPP Charge unavailable — MPP_SECRET_KEY (>=32 bytes) and STELLAR_RECIPIENT are required" });
  });
}

// Internal purchase execution for AgentOS (shared-secret guarded; the main
// app has already passed the deterministic agent policy gate before calling).
app.post("/internal/purchase", async (req, res) => {
  const provided = req.header("x-internal-secret") ?? "";
  if (!INTERNAL_SECRET || provided !== INTERNAL_SECRET) {
    res.status(401).json({ error: "invalid internal secret" });
    return;
  }
  const kind = (req.body as { kind?: unknown } | null)?.kind;
  try {
    if (kind === "x402") {
      const txHash = await purchaseX402(`http://127.0.0.1:${PORT}/paid/supplier-reliability`);
      res.json({ txHash, kind });
      return;
    }
    if (kind === "mpp-charge") {
      const txHash = await purchaseMppCharge(`http://127.0.0.1:${PORT}/metered/usage-history`);
      res.json({ txHash, kind });
      return;
    }
    res.status(400).json({ error: "kind must be x402 or mpp-charge" });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown";
    res.status(502).json({ error: "purchase failed", detail: message.slice(0, 300) });
    // Self-heal: after several in-process facilitator settlements the x402
    // client intermittently fails to parse its own 402 requirements header
    // ("Invalid base64 JSON header") and retries cannot recover within the
    // same process. A fresh process settles immediately (verified on VPS) —
    // exit and let the container supervisor restart us.
    if (message.includes("Invalid base64 JSON header")) {
      console.error("[paid-api] x402 header-parse degradation detected — restarting process for self-heal");
      setTimeout(() => process.exit(1), 250);
    }
  }
});

app.listen(PORT, () => {
  console.log(`[paid-api] listening on :${PORT} network=${NETWORK} x402=${!!PAY_TO} mppCharge=${mppEnabled} facilitator=${facilitatorUrl}`);
});
