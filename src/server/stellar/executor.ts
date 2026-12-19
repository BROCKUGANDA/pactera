// Settlement Executor adapter — the seam between commercial policy and on-chain
// execution. Two drivers implement the same contract:
//
//   native-escrow : real Stellar testnet XLM escrow between provisioned accounts.
//                   Explicitly labelled in the UI as the pre-contract rail.
//   soroban       : invokes the deployed PACTERRA Soroban suite (Escrow Vault,
//                   Agreement Registry, Obligation Controller, Authorization
//                   Policy, Fee Router, Evidence Registry). Arguments are encoded
//                   from each contract's own WASM spec via the SDK Spec class
//                   (single source of truth for the ABI), auth-signed by the
//                   required custodial testnet keypairs (operator / org
//                   treasuries — never in the browser), submitted, and polled
//                   to confirmation. Authorization refs are real policy u32s.
//
// Selection is environment-driven (SETTLEMENT_EXECUTOR) and surfaced on every
// agreement and transaction so users always know which rail moved their money.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "@/server/errors";
import { env } from "@/server/config";
import {
  submitPayment,
  soroban,
  horizon,
  keypairForRef,
  networkPassphrase,
  stroopsToXlm,
} from "@/server/stellar/network";
import {
  Keypair,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { AssembledTransaction, Spec } from "@stellar/stellar-sdk/contract";

export interface ReleaseRequest {
  escrowAddress: string;
  escrowKeyRef: string;
  destination: string;
  amountMinor: string;
  obligationKey: string;
  agreementRef: string;
  idempotencyKey: string;
  contractId?: string;
  authorizationRef: string;
  /** Soroban agreement_registry id (required on the soroban rail). */
  agreementId?: number;
  /** Policy-contract authorization ref (required on the soroban rail). */
  authRef?: number;
}

export interface RefundRequest {
  escrowAddress: string;
  escrowKeyRef: string;
  destination: string;
  amountMinor: string;
  agreementRef: string;
  idempotencyKey: string;
  authorizationRef: string;
  contractId?: string;
  agreementId?: number;
  obligationKey?: string;
  authRef?: number;
}

export interface ExecutorResult {
  txHash: string;
  ledger: number;
  from: string;
  to: string;
  amountMinor: string;
  executor: "native-escrow" | "soroban";
  /** Soroban submission accepted but confirmation polling exhausted its budget —
   *  the caller must treat the instruction as SUBMITTED, never FAILED/retry. */
  pending?: boolean;
}

export interface SettlementExecutor {
  readonly kind: "native-escrow" | "soroban";
  readonly available: boolean;
  release(req: ReleaseRequest): Promise<ExecutorResult>;
  refund(req: RefundRequest): Promise<ExecutorResult>;
  health(): Promise<{ ok: boolean; latencyMs: number; detail: string }>;
}

export interface ObligationSpec {
  key: string;
  title: string;
  allocationMinor: string;
  dependencies: string[];
  evidenceRequirementsHash: string;
}

/** SDK 17.5 wraps contract Result returns as { value } — unwrap single-key wrappers. */
function unwrapSdkResult(value: unknown): unknown {
  if (value && typeof value === "object" && "value" in value) {
    const record: Record<string, unknown> = value;
    if (Object.keys(record).length === 1) return record.value;
  }
  return value;
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** Platform operator keypair (contract admin) from DevVault — testnet only. */
export function operatorKeypair(): Keypair {
  return keypairForRef("soroban-operator");
}

// ── Contract specs (ABI source of truth = deployed WASM) ─────────────────────

type ContractKey = "registry" | "policy" | "controller" | "vault" | "feeRouter" | "evidence";

const WASM_FILES: Record<ContractKey, string> = {
  registry: "pacterra_agreement_registry.wasm",
  policy: "pacterra_authorization_policy.wasm",
  controller: "pacterra_obligation_controller.wasm",
  vault: "pacterra_escrow_vault.wasm",
  feeRouter: "pacterra_fee_router.wasm",
  evidence: "pacterra_evidence_registry.wasm",
};

const specCache = new Map<ContractKey, Spec>();

/** Extract the `contractspecv0` custom section bytes from a WASM binary. */
function extractContractSpec(wasm: Buffer): Uint8Array {
  let offset = 8; // wasm magic + version
  const readVarU32 = (start: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let pos = start;
    for (;;) {
      const byte = wasm[pos++];
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return [result >>> 0, pos];
  };
  while (offset < wasm.length) {
    const sectionId = wasm[offset++];
    const [sectionSize, afterSize] = readVarU32(offset);
    offset = afterSize;
    if (sectionId === 0) {
      const [nameLen, afterNameLen] = readVarU32(offset);
      const name = wasm.subarray(afterNameLen, afterNameLen + nameLen).toString("utf8");
      if (name === "contractspecv0") {
        return wasm.subarray(afterNameLen + nameLen, offset + sectionSize);
      }
    }
    offset += sectionSize;
  }
  throw new Error("contractspecv0 custom section not found in wasm");
}

function contractSpec(key: ContractKey): Spec {
  const cached = specCache.get(key);
  if (cached) return cached;
  const dir =
    process.env.PACTERRA_WASM_DIR ??
    join(process.cwd(), "contracts/target/wasm32v1-none/release");
  const wasm = readFileSync(join(dir, WASM_FILES[key]));
  const spec = new Spec(extractContractSpec(wasm));
  specCache.set(key, spec);
  return spec;
}

// ── Native escrow executor ────────────────────────────────────────────────────

class NativeEscrowExecutor implements SettlementExecutor {
  readonly kind = "native-escrow" as const;
  readonly available = true;

  async release(req: ReleaseRequest): Promise<ExecutorResult> {
    const res = await submitPayment({
      sourceKeyRef: req.escrowKeyRef,
      destination: req.destination,
      amountMinor: req.amountMinor,
      memo: `REL ${req.obligationKey} ${req.agreementRef}`.slice(0, 28),
    });
    return { ...res, executor: this.kind };
  }

  async refund(req: RefundRequest): Promise<ExecutorResult> {
    const res = await submitPayment({
      sourceKeyRef: req.escrowKeyRef,
      destination: req.destination,
      amountMinor: req.amountMinor,
      memo: `RFND ${req.agreementRef}`.slice(0, 28),
    });
    return { ...res, executor: this.kind };
  }

  async health(): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
    const t0 = Date.now();
    try {
      await horizon().root();
      return { ok: true, latencyMs: Date.now() - t0, detail: "Horizon reachable (native-escrow rail)" };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, detail: `Horizon unreachable: ${(err as Error).message}` };
    }
  }
}

// ── Soroban executor ──────────────────────────────────────────────────────────

interface InvokeOpts {
  contractKey: ContractKey;
  contractId: string;
  fn: string;
  nativeArgs: Record<string, unknown>;
  submitter: Keypair;
  /** Non-submitter auth-entry signers (approver / issuer custodial keys). */
  authSigners?: Keypair[];
}

class SorobanExecutor implements SettlementExecutor {
  readonly kind = "soroban" as const;

  get available(): boolean {
    return (
      !!env.SOROBAN_ESCROW_CONTRACT_ID &&
      !!env.SOROBAN_AGREEMENT_REGISTRY_ID &&
      !!env.SOROBAN_POLICY_CONTRACT_ID &&
      !!env.SOROBAN_CONTROLLER_CONTRACT_ID &&
      !!env.SOROBAN_FEE_ROUTER_CONTRACT_ID &&
      !!env.SOROBAN_EVIDENCE_REGISTRY_ID
    );
  }

  private requireIds(): Record<ContractKey, string> {
    if (!this.available) {
      throw new AppError(
        "CONFIGURATION_ERROR",
        "Soroban rail requires all six contract ids (escrow, registry, policy, controller, fee router, evidence) — see contracts/README.md deployment"
      );
    }
    return {
      vault: env.SOROBAN_ESCROW_CONTRACT_ID,
      registry: env.SOROBAN_AGREEMENT_REGISTRY_ID,
      policy: env.SOROBAN_POLICY_CONTRACT_ID,
      controller: env.SOROBAN_CONTROLLER_CONTRACT_ID,
      feeRouter: env.SOROBAN_FEE_ROUTER_CONTRACT_ID,
      evidence: env.SOROBAN_EVIDENCE_REGISTRY_ID,
    };
  }

  private async invoke(opts: InvokeOpts): Promise<{ txHash: string; ledger: number; result: unknown; pending: boolean }> {
    const rpc = soroban();
    const spec = contractSpec(opts.contractKey);
    let assembled: AssembledTransaction<unknown>;
    try {
      assembled = await AssembledTransaction.build({
        method: opts.fn,
        args: spec.funcArgsToScVals(opts.fn, opts.nativeArgs),
        contractId: opts.contractId,
        networkPassphrase: networkPassphrase(),
        rpcUrl: env.STELLAR_SOROBAN_RPC_URL,
        publicKey: opts.submitter.publicKey(),
        parseResultXdr: (x) => spec.funcResToNative(opts.fn, x),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Simulation failures are deterministic eligibility failures, not outages.
      throw new AppError("SETTLEMENT_INELIGIBLE", `Contract ${opts.fn} simulation failed: ${message.slice(0, 300)}`);
    }
    if (process.env.DEBUG_SOROBAN_AUTH) {
      try {
        console.log(
          `[soroban-auth] ${opts.fn} unsigned=${JSON.stringify((assembled as unknown as { unsignedAddresses: (o: { includeDelegates: boolean }) => string[] }).unsignedAddresses({ includeDelegates: false }))}` +
            ` needsNonInvoker=${JSON.stringify(assembled.needsNonInvokerSigningBy())}` +
            ` signers=${JSON.stringify((opts.authSigners ?? []).map((s) => s.publicKey()))} submitter=${opts.submitter.publicKey()}`
        );
      } catch (debugErr) {
        console.log(`[soroban-auth] ${opts.fn} introspection failed: ${(debugErr as Error).message}`);
      }
    }
    for (const signer of opts.authSigners ?? []) {
      try {
        await assembled.signAuthEntries({
          address: signer.publicKey(),
          signAuthEntry: signer,
        });
      } catch (err) {
        // SDK v17 throws NoUnsignedNonInvokerAuthEntriesError when simulation
        // returned no unsigned non-invoker entries (e.g. the deployed contract
        // raises no separate issuer entry, or entries arrive pre-satisfied).
        // The auth signer is then not needed; on-chain submission remains the
        // authority and will reject deterministically if auth is truly missing.
        const name = (err as Error)?.name ?? "";
        const message = err instanceof Error ? err.message : String(err);
        if (name.includes("NoUnsignedNonInvokerAuthEntries") || message.includes("No unsigned non-invoker auth entries")) {
          console.warn(
            `[soroban] ${opts.fn}: no unsigned non-invoker auth entries for ${signer.publicKey()} — proceeding to submit (simulation raised no separate entry)`
          );
          continue;
        }
        throw err;
      }
    }
    await assembled.sign({
      signTransaction: async (txXdr: string) => {
        const tx = TransactionBuilder.fromXDR(txXdr, networkPassphrase());
        tx.sign(opts.submitter);
        return { signedTxXdr: tx.toXDR(), signerAddress: opts.submitter.publicKey() };
      },
    });
    const signedTx = assembled.signed;
    if (!signedTx) {
      throw new AppError("INTEGRATION_UNAVAILABLE", `Contract ${opts.fn} produced no signed transaction`);
    }
    const send = await rpc.sendTransaction(signedTx);
    if (send.status === "ERROR") {
      throw new AppError(
        "INTEGRATION_UNAVAILABLE",
        `Contract ${opts.fn} submission rejected (sendTransaction ERROR, hash ${send.hash || "none"})`
      );
    }
    const txHash = send.hash;
    if (!txHash) {
      throw new AppError("INTEGRATION_UNAVAILABLE", `Contract ${opts.fn} submission returned no hash (status ${send.status})`);
    }
    // Bounded confirmation polling. Exhaustion returns pending=true (the tx may
    // still land) — callers must never mark the instruction FAILED on timeout.
    for (let attempt = 0; attempt < 6; attempt++) {
      const status = await rpc.getTransaction(txHash).catch(() => null);
      if (status?.status === "SUCCESS") {
        const ledger = status.status === "SUCCESS" ? (status.ledger ?? 0) : 0;
        return { txHash, ledger, result: unwrapSdkResult(assembled.result), pending: false };
      }
      if (status?.status === "FAILED") {
        throw new AppError("SETTLEMENT_INELIGIBLE", `Contract ${opts.fn} failed on-chain (tx ${txHash})`);
      }
      if (attempt < 5) await sleep(5000);
    }
    return { txHash, ledger: 0, result: unwrapSdkResult(assembled.result), pending: true };
  }

  /** Read-only simulation call; returns the spec-decoded native result. */
  private async view(contractKey: ContractKey, contractId: string, fn: string, nativeArgs: Record<string, unknown>): Promise<unknown> {
    const spec = contractSpec(contractKey);
    try {
      const assembled = await AssembledTransaction.build({
        method: fn,
        args: spec.funcArgsToScVals(fn, nativeArgs),
        contractId,
        networkPassphrase: networkPassphrase(),
        rpcUrl: env.STELLAR_SOROBAN_RPC_URL,
        publicKey: operatorKeypair().publicKey(),
        parseResultXdr: (x) => spec.funcResToNative(fn, x),
      });
      return unwrapSdkResult(assembled.result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new AppError("INTEGRATION_UNAVAILABLE", `Contract view ${fn} failed: ${message.slice(0, 300)}`);
    }
  }

  // ── Agreement / obligation registration ──

  async registerAgreement(opts: {
    buyer: string; supplier: string; verifier?: string | null;
    configHash: string; expiryLedger: number;
  }): Promise<number> {
    const ids = this.requireIds();
    const operator = operatorKeypair();
    const { result } = await this.invoke({
      contractKey: "registry",
      contractId: ids.registry,
      fn: "register_agreement",
      nativeArgs: {
        caller: operator.publicKey(),
        participants: {
          buyer: opts.buyer,
          supplier: opts.supplier,
          verifier: opts.verifier ?? null,
        },
        config_hash: opts.configHash,
        expiry_ledger: opts.expiryLedger,
      },
      submitter: operator,
    });
    return Number(result);
  }

  async registerObligations(agreementId: number, obligations: ObligationSpec[]): Promise<void> {
    const ids = this.requireIds();
    const operator = operatorKeypair();
    await this.invoke({
      contractKey: "controller",
      contractId: ids.controller,
      fn: "register_obligations",
      nativeArgs: {
        caller: operator.publicKey(),
        agreement_id: agreementId,
        obligations: obligations.map((o) => ({
          key: o.key,
          title: o.title,
          allocation: BigInt(o.allocationMinor),
          dependencies: o.dependencies,
          evidence_requirements_hash: o.evidenceRequirementsHash,
          state: { tag: "Pending" },
          held: false,
        })),
      },
      submitter: operator,
    });
  }

  async fund(req: { buyerKeypair: Keypair; agreementId: number; amountMinor: string }): Promise<ExecutorResult> {
    const ids = this.requireIds();
    const { txHash, ledger, pending } = await this.invoke({
      contractKey: "vault",
      contractId: ids.vault,
      fn: "fund",
      nativeArgs: {
        caller: req.buyerKeypair.publicKey(),
        agreement_id: req.agreementId,
        amount: BigInt(req.amountMinor),
      },
      submitter: req.buyerKeypair,
    });
    return {
      txHash, ledger, from: req.buyerKeypair.publicKey(), to: ids.vault,
      amountMinor: req.amountMinor, executor: this.kind, pending,
    };
  }

  async submitEvidence(req: { agreementId: number; obligationKey: string; bundleRef: string }): Promise<void> {
    const ids = this.requireIds();
    const operator = operatorKeypair();
    await this.invoke({
      contractKey: "controller",
      contractId: ids.controller,
      fn: "submit_evidence",
      nativeArgs: {
        caller: operator.publicKey(),
        agreement_id: req.agreementId,
        key: req.obligationKey,
        bundle_ref: req.bundleRef,
      },
      submitter: operator,
    });
  }

  async verifyObligation(req: { verifierKeypair: Keypair; agreementId: number; obligationKey: string }): Promise<void> {
    const ids = this.requireIds();
    await this.invoke({
      contractKey: "controller",
      contractId: ids.controller,
      fn: "verify",
      nativeArgs: {
        caller: req.verifierKeypair.publicKey(),
        agreement_id: req.agreementId,
        key: req.obligationKey,
      },
      submitter: req.verifierKeypair,
    });
  }

  /** Record a single-use policy authorization; approver co-signs the auth entry. */
  async recordAuthorization(req: {
    agreementId: number; obligationKey: string; amountMinor: string;
    approverKeypair: Keypair; ttlLedgers?: number;
  }): Promise<number> {
    const ids = this.requireIds();
    const operator = operatorKeypair();
    const { result } = await this.invoke({
      contractKey: "policy",
      contractId: ids.policy,
      fn: "record_authorization",
      nativeArgs: {
        caller: operator.publicKey(),
        agreement_id: req.agreementId,
        obligation_key: req.obligationKey,
        approver: req.approverKeypair.publicKey(),
        amount: BigInt(req.amountMinor),
        ttl_ledgers: req.ttlLedgers ?? 100_000,
      },
      submitter: operator,
      authSigners: [req.approverKeypair],
    });
    return Number(result);
  }

  async authorizeObligation(req: { agreementId: number; obligationKey: string }): Promise<void> {
    const ids = this.requireIds();
    const operator = operatorKeypair();
    await this.invoke({
      contractKey: "controller",
      contractId: ids.controller,
      fn: "authorize",
      nativeArgs: {
        caller: operator.publicKey(),
        agreement_id: req.agreementId,
        key: req.obligationKey,
      },
      submitter: operator,
    });
  }

  async anchorEvidence(req: {
    agreementId: number; obligationKey: string; bundleRef: string;
    issuerKeypair: Keypair; contentHashHex: string;
  }): Promise<{ txHash: string; pending: boolean; alreadyAnchored?: boolean }> {
    const ids = this.requireIds();
    const operator = operatorKeypair();
    const contentHash = Buffer.from(req.contentHashHex.replace(/^0x/, ""), "hex");
    // Idempotent re-anchor: the registry keys anchors by content hash alone and
    // rejects duplicates (PacterraError::DuplicateEvidence = 19). Retried syncs
    // and deterministic demo content therefore pre-check the existing anchor
    // and report it as already anchored instead of failing simulation.
    try {
      const existing = (await this.view("evidence", ids.evidence, "get_anchor_raw", {
        content_hash: contentHash,
      })) as { revoked?: boolean } | null;
      if (existing) {
        if (existing.revoked) {
          throw new AppError("SETTLEMENT_INELIGIBLE", "Evidence anchor exists on-chain but has been revoked");
        }
        return { txHash: "", pending: false, alreadyAnchored: true };
      }
    } catch (err) {
      if (err instanceof AppError && err.code === "SETTLEMENT_INELIGIBLE") throw err;
      // NotFound (#4) and other view failures fall through to the anchor invoke,
      // which surfaces the authoritative simulation/submission result.
    }
    const { txHash, pending } = await this.invoke({
      contractKey: "evidence",
      contractId: ids.evidence,
      fn: "anchor",
      nativeArgs: {
        caller: operator.publicKey(),
        agreement_id: req.agreementId,
        obligation_key: req.obligationKey,
        bundle_ref: req.bundleRef,
        issuer: req.issuerKeypair.publicKey(),
        content_hash: contentHash,
      },
      submitter: operator,
      authSigners: [req.issuerKeypair],
    });
    return { txHash, pending };
  }

  async remaining(agreementId: number): Promise<string> {
    const ids = this.requireIds();
    const result = await this.view("vault", ids.vault, "remaining", { agreement_id: agreementId });
    return BigInt(result as bigint).toString();
  }

  // ── Money movement ──

  async release(req: ReleaseRequest): Promise<ExecutorResult> {
    const ids = this.requireIds();
    if (req.agreementId === undefined || req.authRef === undefined) {
      throw new AppError("CONFIGURATION_ERROR", "Soroban release requires agreementId (u32) and authRef (policy u32)");
    }
    const operator = operatorKeypair();
    const { txHash, ledger, pending } = await this.invoke({
      contractKey: "vault",
      contractId: ids.vault,
      fn: "release",
      nativeArgs: {
        caller: operator.publicKey(),
        agreement_id: req.agreementId,
        obligation_key: req.obligationKey,
        to: req.destination,
        amount: BigInt(req.amountMinor),
        auth_ref: req.authRef,
      },
      submitter: operator,
    });
    return {
      txHash, ledger, from: ids.vault, to: req.destination,
      amountMinor: req.amountMinor, executor: this.kind, pending,
    };
  }

  async refund(req: RefundRequest): Promise<ExecutorResult> {
    const ids = this.requireIds();
    if (req.agreementId === undefined || req.authRef === undefined || !req.obligationKey) {
      throw new AppError("CONFIGURATION_ERROR", "Soroban refund requires agreementId, obligationKey and authRef");
    }
    const operator = operatorKeypair();
    const { txHash, ledger, pending } = await this.invoke({
      contractKey: "vault",
      contractId: ids.vault,
      fn: "refund",
      nativeArgs: {
        caller: operator.publicKey(),
        agreement_id: req.agreementId,
        obligation_key: req.obligationKey,
        amount: BigInt(req.amountMinor),
        auth_ref: req.authRef,
      },
      submitter: operator,
    });
    return {
      txHash, ledger, from: ids.vault, to: req.destination,
      amountMinor: req.amountMinor, executor: this.kind, pending,
    };
  }

  async health(): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
    const t0 = Date.now();
    try {
      const net = await soroban().getNetwork();
      return { ok: true, latencyMs: Date.now() - t0, detail: `Soroban RPC reachable (protocol ${net.protocolVersion})` };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, detail: `Soroban RPC unreachable: ${(err as Error).message}` };
    }
  }
}

// ── Registry ─────────────────────────────────────────────────────────────────

const nativeExecutor = new NativeEscrowExecutor();
const sorobanExecutor = new SorobanExecutor();

export function activeExecutor(): SettlementExecutor {
  if (env.SETTLEMENT_EXECUTOR === "soroban") {
    if (!sorobanExecutor.available) {
      throw new AppError(
        "INTEGRATION_UNAVAILABLE",
        "SETTLEMENT_EXECUTOR=soroban but no contract deployed; falling back is forbidden — fix configuration."
      );
    }
    return sorobanExecutor;
  }
  return nativeExecutor;
}

export function executorFor(agreementExecutor: string): SettlementExecutor {
  return agreementExecutor === "soroban" ? sorobanExecutor : nativeExecutor;
}

export function sorobanRail(): SorobanExecutor {
  return sorobanExecutor;
}

export function executorLabel(executor: string): string {
  return executor === "soroban"
    ? "Soroban Escrow Vault contract"
    : "Native escrow rail (real Stellar testnet XLM, pre-contract settlement executor)";
}

export { nativeExecutor, sorobanExecutor, stroopsToXlm };
