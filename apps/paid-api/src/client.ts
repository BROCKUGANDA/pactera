// Agent purchase client for the paid-API sidecar — pays with testnet USDC
// via x402 (facilitator-settled, zero-XLM payer) or MPP Charge (direct SAC
// transfer). The payer secret (PAYER_SECRET, Stellar S...) lives only in
// this sidecar's environment; browsers never sign payment auth entries.

import "dotenv/config";
import { pathToFileURL } from "node:url";
import { Horizon } from "@stellar/stellar-sdk";
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { Mppx } from "@stellar/mpp/charge/client";
import * as stellarCharge from "@stellar/mpp/charge/client";
import * as StellarSdk from "@stellar/stellar-sdk";

const NETWORK = (process.env.X402_NETWORK ?? "stellar:testnet") as `${string}:${string}`;
const BASE_URL = `http://127.0.0.1:${process.env.PAID_API_PORT ?? "4310"}`;

function payerSecret(): string {
  const secret = process.env.PAYER_SECRET ?? "";
  if (!secret.startsWith("S")) {
    throw new Error("PAYER_SECRET (Stellar S... testnet secret) is not configured in apps/paid-api/.env");
  }
  return secret;
}

/**
 * Fallback settlement discovery: Horizon lists SAC transfers as
 * invoke_host_function records (no amount field), so match by time window
 * first (records newer than the purchase start), then by exact amount.
 */
async function findRecentPaymentTx(amount: string, sinceMs: number): Promise<string> {
  const payer = StellarSdk.Keypair.fromSecret(payerSecret()).publicKey();
  // MPP pull-mode: the SERVER submits, so the invoke record may sit under the
  // recipient/submitter account rather than the payer. Search both.
  const recipient = (process.env.STELLAR_RECIPIENT ?? "").trim();
  const accounts = recipient ? [payer, recipient] : [payer];
  const horizon = new Horizon.Server(process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org");
  for (let attempt = 0; attempt < 8; attempt++) {
    for (const accountId of accounts) {
      const page = await horizon.payments().forAccount(accountId).order("desc").limit(10).call();
      const records = page.records as unknown as {
        type: string; amount?: string; transaction_hash: string; created_at: string;
      }[];
      const fresh = records.filter((r) => new Date(r.created_at).getTime() >= sinceMs - 5000);
      const byAmount = fresh.find((r) => r.amount === amount);
      if (byAmount) return byAmount.transaction_hash;
    }
    for (const accountId of accounts) {
      const page = await horizon.payments().forAccount(accountId).order("desc").limit(10).call();
      const records = page.records as unknown as {
        type: string; amount?: string; transaction_hash: string; created_at: string;
      }[];
      const fresh = records.filter((r) => new Date(r.created_at).getTime() >= sinceMs - 5000);
      const invoke = fresh.find((r) => r.type === "invoke_host_function");
      if (invoke) return invoke.transaction_hash;
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  throw new Error(`no recent ${amount} USDC payment found for payer ${payer.slice(0, 8)}…`);
}

export async function purchaseX402(url: string): Promise<string> {
  const startedAt = Date.now();
  const signer = createEd25519Signer(payerSecret(), NETWORK);
  const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network: NETWORK, client: new ExactStellarScheme(signer) }],
  });
  // The hosted testnet facilitator intermittently returns malformed 402
  // requirements ("Invalid base64 JSON header") — retry transient failures.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetchWithPayment(url);
      if (!res.ok) throw new Error(`x402 purchase failed with status ${res.status}`);
      await res.json().catch(() => null);
      const headerHash =
        res.headers.get("x-settlement-hash") ?? res.headers.get("x402-settlement-hash");
      return headerHash ?? (await findRecentPaymentTx("0.0500000", startedAt));
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 4000));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("x402 purchase failed after retries");
}

export async function purchaseMppCharge(url: string): Promise<string> {
  const startedAt = Date.now();
  const keypair = StellarSdk.Keypair.fromSecret(payerSecret());
  let paidHash: string | null = null;
  const mppx = Mppx.create({
    methods: [
      stellarCharge.charge({
        keypair,
        mode: "pull",
        onProgress(event: { type: string; hash?: string }) {
          // 'paid' fires in push mode; 'confirming' carries the hash earlier.
          if ((event.type === "paid" || event.type === "confirming") && event.hash) paidHash = event.hash;
        },
      }),
    ],
  });
  const res = await mppx.fetch(url);
  if (!res.ok) throw new Error(`MPP Charge purchase failed with status ${res.status}`);
  await res.json().catch(() => null);
  return paidHash ?? findRecentPaymentTx("0.0010000", startedAt);
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const mode = process.argv[2] ?? "both";
  try {
    if (mode === "x402" || mode === "both") {
      const txHash = await purchaseX402(`${BASE_URL}/paid/supplier-reliability`);
      console.log(`x402 purchase settled: ${txHash}`);
    }
    if (mode === "mpp-charge" || mode === "both") {
      const txHash = await purchaseMppCharge(`${BASE_URL}/metered/usage-history`);
      console.log(`MPP Charge purchase settled: ${txHash}`);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
