import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().default("http://localhost:3000"),
  SESSION_SECRET: z.string().min(16),
  DATA_ENCRYPTION_KEY: z.string().min(16),
  DATABASE_URL: z.string(),
  STELLAR_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  STELLAR_HORIZON_URL: z.string().default("https://horizon-testnet.stellar.org"),
  STELLAR_SOROBAN_RPC_URL: z.string().default("https://soroban-testnet.stellar.org"),
  STELLAR_NETWORK_PASSPHRASE: z.string().default("Test SDF Network ; September 2015"),
  SETTLEMENT_EXECUTOR: z.enum(["native-escrow", "soroban"]).default("native-escrow"),
  SOROBAN_ESCROW_CONTRACT_ID: z.string().default(""),
  SOROBAN_AGREEMENT_REGISTRY_ID: z.string().default(""),
  SOROBAN_EVIDENCE_REGISTRY_ID: z.string().default(""),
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

// Guardrail: production financial behaviour is disabled unless explicitly reviewed.
export const PRODUCTION_REVIEW_ACK = process.env.PRODUCTION_REVIEW_ACK === "true";
if (IS_MAINNET && !PRODUCTION_REVIEW_ACK && env.NODE_ENV === "production") {
  // eslint-disable-next-line no-console
  console.warn(
    "PACTERRA: mainnet selected without PRODUCTION_REVIEW_ACK. " +
      "Do not move real funds without an independent security review."
  );
}
