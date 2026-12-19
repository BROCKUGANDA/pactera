import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().default("http://localhost:3000"),
  SESSION_SECRET: z.string().default(""), // deprecated/unused (sessions are random+hashed); accepted for env compat
  DATA_ENCRYPTION_KEY: z.string().min(16),
  WORKER_TOKEN: z.string().min(32),
  PLATFORM_TREASURY_ADDRESS: z.string().default(""),
  TRUST_PROXY: z.string().default("false").transform((v) => v === "true"),
  REDIS_URL: z.string().default(""),
  NATS_URL: z.string().default(""),
  TEMPORAL_ADDRESS: z.string().default(""),
  ORACLE_URL: z.string().default(""),
  ORACLE_API_KEY: z.string().default(""),
  ERP_URL: z.string().default(""),
  ERP_API_KEY: z.string().default(""),
  LOGISTICS_URL: z.string().default(""),
  LOGISTICS_API_KEY: z.string().default(""),
  // Document/evidence storage: S3-compatible when bucket+credentials are set,
  // otherwise the local filesystem driver (see src/server/storage/documents.ts).
  PACTERRA_DOCUMENTS_DIR: z.string().default(""),
  S3_ENDPOINT: z.string().default(""),
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: z.string().default(""),
  S3_ACCESS_KEY_ID: z.string().default(""),
  S3_SECRET_ACCESS_KEY: z.string().default(""),
  S3_FORCE_PATH_STYLE: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().default(""),
  SENTRY_DSN: z.string().default(""),
  PAID_API_URL: z.string().default(""), // apps/paid-api sidecar base URL (x402/MPP)
  PAYSTACK_SECRET_KEY: z.string().default(""), // unset = billing checkout returns 503 (not configured)
  PAYSTACK_CURRENCY: z.string().default("USD"),
  RESEND_API_KEY: z.string().default(""), // unset = email dispatch is a no-op (logged as skipped in tests/dev)
  RESEND_FROM: z.string().default("PACTERRA <notifications@aiazimara.com>"),
  PAID_API_INTERNAL_SECRET: z.string().default(""),
  DATABASE_URL: z.string(),
  STELLAR_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  STELLAR_HORIZON_URL: z.string().default("https://horizon-testnet.stellar.org"),
  STELLAR_SOROBAN_RPC_URL: z.string().default("https://soroban-testnet.stellar.org"),
  STELLAR_NETWORK_PASSPHRASE: z.string().default("Test SDF Network ; September 2015"),
  SETTLEMENT_EXECUTOR: z.enum(["native-escrow", "soroban"]).default("native-escrow"),
  SOROBAN_ESCROW_CONTRACT_ID: z.string().default(""),
  SOROBAN_AGREEMENT_REGISTRY_ID: z.string().default(""),
  SOROBAN_EVIDENCE_REGISTRY_ID: z.string().default(""),
  SOROBAN_POLICY_CONTRACT_ID: z.string().default(""),
  SOROBAN_CONTROLLER_CONTRACT_ID: z.string().default(""),
  SOROBAN_FEE_ROUTER_CONTRACT_ID: z.string().default(""),
  ENABLE_FRIENDBOT_FUNDING: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  SETTLEMENT_FEE_BPS: z.coerce.number().int().min(0).max(1000).default(25),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
}

export const env = parsed.data;

export const IS_MAINNET = env.STELLAR_NETWORK === "mainnet";

// Fail closed on half-switched networks: mainnet selection with testnet
// endpoints left in place is a configuration error, not a silent testnet run.
if (IS_MAINNET) {
  const testnetDefaults = [
    env.STELLAR_HORIZON_URL.includes("horizon-testnet"),
    env.STELLAR_SOROBAN_RPC_URL.includes("soroban-testnet"),
    env.STELLAR_NETWORK_PASSPHRASE === "Test SDF Network ; September 2015",
  ];
  if (testnetDefaults.some(Boolean)) {
    throw new Error(
      "PACTERRA: STELLAR_NETWORK=mainnet but Horizon/RPC/passphrase still point at testnet defaults — set all three explicitly."
    );
  }
}

// Guardrail: production financial behaviour is disabled unless explicitly reviewed.
export const PRODUCTION_REVIEW_ACK = process.env.PRODUCTION_REVIEW_ACK === "true";
if (IS_MAINNET && !PRODUCTION_REVIEW_ACK && env.NODE_ENV === "production") {
  // eslint-disable-next-line no-console
  console.warn(
    "PACTERRA: mainnet selected without PRODUCTION_REVIEW_ACK. " +
      "Do not move real funds without an independent security review."
  );
}
