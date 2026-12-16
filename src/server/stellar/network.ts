// Typed Stellar client — network adapters, account provisioning, key custody.
// TESTNET GUARDRAIL: platform-held testnet keys are stored encrypted in DevVault
// with an explicit note. Production deployments must use delegated smart-account
// authorization or external signing; the platform never holds production keys.

import {
  Asset,
  Keypair,
  Horizon,
  rpc as SorobanRpc,
  TransactionBuilder,
  Operation,
  Memo,
  BASE_FEE,
} from "@stellar/stellar-sdk";
import { prisma } from "@/server/db";
import { encryptSecret, decryptSecret } from "@/server/crypto";
import { env, IS_MAINNET } from "@/server/config";
import { AppError } from "@/server/errors";

const PASSPHRASE = env.STELLAR_NETWORK_PASSPHRASE as string;

let horizonServer: Horizon.Server | null = null;
export function horizon(): Horizon.Server {
  if (!horizonServer) {
    horizonServer = new Horizon.Server(env.STELLAR_HORIZON_URL);
  }
  return horizonServer;
}

let sorobanServer: SorobanRpc.Server | null = null;
export function soroban(): SorobanRpc.Server {
  if (!sorobanServer) {
    sorobanServer = new SorobanRpc.Server(env.STELLAR_SOROBAN_RPC_URL);
  }
  return sorobanServer;
}

export function networkPassphrase(): string {
  return PASSPHRASE;
}

export const NATIVE_ASSET = { code: "XLM" };

export function baseFee(): string {
  return BASE_FEE;
}

/** Create a fresh testnet account and store its key encrypted in the DevVault. */
export async function provisionTestnetAccount(ref: string, note: string): Promise<{
  address: string;
  keyRef: string;
}> {
  const pair = Keypair.random();
  await friendbotFund(pair.publicKey());
  await prisma.devVault.create({
    data: {
      ref,
      encrypted: encryptSecret(pair.secret(), env.DATA_ENCRYPTION_KEY),
      note: `${note} [${env.STELLAR_NETWORK.toUpperCase()} TESTNET ONLY — never for production funds]`,
    },
  });
  registerDevKey(ref, encryptSecret(pair.secret(), env.DATA_ENCRYPTION_KEY));
  return { address: pair.publicKey(), keyRef: ref };
}

/** Friendbot funding — testnet only. */
export async function friendbotFund(address: string): Promise<void> {
  if (IS_MAINNET || !env.ENABLE_FRIENDBOT_FUNDING) {
    throw new AppError("INTEGRATION_UNAVAILABLE", "Friendbot funding is disabled");
  }
  const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(address)}`);
  if (!res.ok) {
    throw new AppError("INTEGRATION_UNAVAILABLE", `Friendbot funding failed (${res.status})`);
  }
}

// DevVault registry: encrypted secrets are preloaded per process; decrypted
// keypairs are cached in memory only, never persisted in plaintext.
const keyCache = new Map<string, Keypair>();
const devRegistry = new Map<string, string>();

export function registerDevKey(ref: string, encrypted: string): void {
  devRegistry.set(ref, encrypted);
  keyCache.delete(ref);
}

export async function preloadDevKeys(): Promise<void> {
  const rows = await prisma.devVault.findMany();
  for (const r of rows) registerDevKey(r.ref, r.encrypted);
}

export function keypairForRef(ref: string): Keypair {
  const cached = keyCache.get(ref);
  if (cached) return cached;
  const encrypted = devRegistry.get(ref);
  if (!encrypted) throw new AppError("NOT_FOUND", `No custodial key reference ${ref}`);
  const kp = Keypair.fromSecret(decryptSecret(encrypted, env.DATA_ENCRYPTION_KEY));
  keyCache.set(ref, kp);
  return kp;
}

/** Build, sign and submit a native XLM payment from a custodial testnet account. */
export async function submitPayment(opts: {
  sourceKeyRef: string;
  destination: string;
  amountMinor: string;
  memo: string;
}): Promise<{ txHash: string; ledger: number; from: string; to: string; amountMinor: string }> {
  const source = keypairForRef(opts.sourceKeyRef);
  const account = await horizon().loadAccount(source.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
    memo: Memo.text(opts.memo.slice(0, 28)),
  })
    .setTimeout(120)
    .addOperation(
      Operation.payment({
        destination: opts.destination,
        amount: stroopsToXlm(opts.amountMinor),
        asset: Asset.native(),
      })
    );
  const tx = builder.build();
  tx.sign(source);
  const submitted = await horizon().submitTransaction(tx);
  return {
    txHash: submitted.hash,
    ledger: submitted.ledger ?? 0,
    from: source.publicKey(),
    to: opts.destination,
    amountMinor: opts.amountMinor,
  };
}

export function xlmToStroops(xlmAmount: string): string {
  const [w, f = ""] = xlmAmount.split(".");
  if (f.length > 7) {
    // Never silently truncate precision — over-precision input is an error.
    throw new AppError("VALIDATION_ERROR", `XLM amount ${xlmAmount} exceeds 7 decimal places`);
  }
  return `${w}${(f + "0000000").slice(0, 7)}`.replace(/^0+(?=\d)/, "");
}

export function stroopsToXlm(stroops: string): string {
  const s = BigInt(stroops).toString().padStart(8, "0");
  const whole = s.slice(0, s.length - 7);
  const frac = s.slice(s.length - 7);
  return `${whole}.${frac}`;
}

export async function getAccountBalance(address: string): Promise<{ availableMinor: string; exists: boolean }> {
  try {
    const account = await horizon().loadAccount(address);
    const native = account.balances.find((b) => b.asset_type === "native");
    return {
      availableMinor: xlmToStroops((native as unknown as { balance: string })?.balance ?? "0"),
      exists: true,
    };
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) return { availableMinor: "0", exists: false };
    throw err;
  }
}

/** Fetch recent successful native payments for an account (reconciliation source). */
export async function fetchAccountPayments(address: string, limit = 50): Promise<
  { txHash: string; direction: "IN" | "OUT"; counterparty: string; amountMinor: string; at: Date }[]
> {
  const page = await horizon().payments().forAccount(address).limit(limit).order("desc").call();
  const rows = page.records as unknown as {
    asset_type: string;
    from: string;
    to: string;
    amount: string;
    transaction_hash: string;
    created_at: string;
  }[];
  return rows
    .filter((r) => r.asset_type === "native")
    .map((r) => ({
      txHash: r.transaction_hash,
      direction: r.from === address ? ("OUT" as const) : ("IN" as const),
      counterparty: r.from === address ? r.to : r.from,
      amountMinor: xlmToStroops(r.amount),
      at: new Date(r.created_at),
    }));
}

/** Horizon lookup by tx hash — the confirmation source for native-rail instructions. */
export async function fetchTransactionStatus(
  txHash: string
): Promise<{ found: boolean; successful: boolean; ledger: number }> {
  try {
    const record = await horizon().transactions().transaction(txHash).call();
    const rec: { successful?: boolean; ledger?: number } = record as unknown as { successful?: boolean; ledger?: number };
    return { found: true, successful: rec.successful ?? false, ledger: rec.ledger ?? 0 };
  } catch (err) {
    if (err && typeof err === "object" && "response" in err) {
      const resp: unknown = err.response;
      if (resp && typeof resp === "object" && "status" in resp && resp.status === 404) {
        return { found: false, successful: false, ledger: 0 };
      }
    }
    throw err;
  }
}

/** Soroban RPC lookup by tx hash — confirmation source for the contract rail. */
export async function fetchSorobanTransactionStatus(
  txHash: string
): Promise<{ found: boolean; successful: boolean; ledger: number }> {
  const res = await soroban().getTransaction(txHash);
  return {
    found: res.status !== "NOT_FOUND",
    successful: res.status === "SUCCESS",
    ledger: res.status === "SUCCESS" || res.status === "FAILED" ? (res.ledger ?? 0) : 0,
  };
}

export const EXPLORER_TX_URL = (txHash: string) =>
  IS_MAINNET
    ? `https://stellar.expert/explorer/tx/${txHash}`
    : `https://stellar.expert/explorer/testnet/tx/${txHash}`;
