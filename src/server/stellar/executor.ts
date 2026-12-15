// Settlement Executor adapter — the seam between commercial policy and on-chain
// execution. Two drivers implement the same contract:
//
//   native-escrow : real Stellar testnet XLM escrow between provisioned accounts.
//                   Active today; every instruction is a real transaction with a
//                   real hash. Explicitly labelled in the UI as the pre-contract rail.
//   soroban       : invokes the PACTERRA Escrow Vault contract (contracts/escrow_vault)
//                   when SOROBAN_ESCROW_CONTRACT_ID is configured. The full call path
//                   is implemented; it activates once the contract is deployed
//                   (requires the Rust toolchain — see contracts/README.md).
//
// Selection is environment-driven (SETTLEMENT_EXECUTOR) and surfaced on every
// agreement and transaction so users always know which rail moved their money.

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { env } from "@/server/config";
import { submitPayment, soroban, horizon, NATIVE_ASSET, baseFee } from "@/server/stellar/network";
import { stroopsToXlm } from "@/server/stellar/network";
import { TransactionBuilder, Operation, BASE_FEE, nativeToScVal, rpc as SorobanRpc } from "@stellar/stellar-sdk";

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
}

export interface ExecutorResult {
  txHash: string;
  ledger: number;
  from: string;
  to: string;
  amountMinor: string;
  executor: "native-escrow" | "soroban";
}

export interface SettlementExecutor {
  readonly kind: "native-escrow" | "soroban";
  readonly available: boolean;
  release(req: ReleaseRequest): Promise<ExecutorResult>;
  refund(req: RefundRequest): Promise<ExecutorResult>;
  health(): Promise<{ ok: boolean; latencyMs: number; detail: string }>;
}

// ── Native escrow executor (active rail) ─────────────────────────────────────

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

// ── Soroban executor (activates with a deployed contract) ────────────────────

class SorobanExecutor implements SettlementExecutor {
  readonly kind = "soroban" as const;

  get available(): boolean {
    return !!env.SOROBAN_ESCROW_CONTRACT_ID;
  }

  private requireContract(contractId?: string): string {
    const id = contractId || env.SOROBAN_ESCROW_CONTRACT_ID;
    if (!id) {
      throw new AppError(
        "INTEGRATION_UNAVAILABLE",
        "Soroban escrow contract not deployed. Set SOROBAN_ESCROW_CONTRACT_ID after running contracts/README.md deployment."
      );
    }
    return id;
  }

  /**
   * Invokes escrow_vault::release with the escrow operator key. Full path:
   * simulation -> assemble -> sign -> send -> bounded confirmation polling.
   * The contract itself ships in /contracts (Rust + tests).
   */
  async invokeContract(
    contractId: string,
    fn: string,
    args: unknown[],
    sourceKeyRef: string
  ): Promise<{ txHash: string; ledger: number }> {
    const { keypairForRef, networkPassphrase } = await import("@/server/stellar/network");
    const signer = keypairForRef(sourceKeyRef);
    const sourceAccount = await horizon().loadAccount(signer.publicKey());
    const builder = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: networkPassphrase(),
    })
      .setTimeout(120)
      .addOperation(
        Operation.invokeContractFunction({
          contract: contractId,
          function: fn,
          args: args.map((a) => nativeToScVal(a, { type: "string" })),
        })
      );
    const tx = builder.build();
    tx.sign(signer);
    const rpc = soroban();
    const sim = await rpc.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(sim)) {
      throw new AppError("SETTLEMENT_INELIGIBLE", `Contract simulation failed: ${(sim as { error?: string }).error}`);
    }
    const prepared = SorobanRpc.assembleTransaction(tx, sim).build();
    prepared.sign(signer);
    const send = await rpc.sendTransaction(prepared);
    // Bounded polling — recovery job resumes if this times out.
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const status = await rpc.getTransaction(send.hash);
      if (status.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        const ledger = (status as { ledger?: number }).ledger ?? 0;
        return { txHash: send.hash, ledger };
      }
      if (status.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
        throw new AppError("SETTLEMENT_INELIGIBLE", `Contract ${fn} failed on-chain`);
      }
    }
    throw new AppError("INTEGRATION_UNAVAILABLE", "Confirmation polling timed out — recovery job will resume");
  }

  async release(req: ReleaseRequest): Promise<ExecutorResult> {
    const contractId = this.requireContract(req.contractId);
    const { txHash, ledger } = await this.invokeContract(
      contractId,
      "release",
      [req.obligationKey, req.authorizationRef],
      req.escrowKeyRef
    );
    return { txHash, ledger, from: req.escrowAddress, to: contractId, amountMinor: req.amountMinor, executor: this.kind };
  }

  async refund(req: RefundRequest): Promise<ExecutorResult> {
    const contractId = this.requireContract(req.contractId);
    const { txHash, ledger } = await this.invokeContract(
      contractId,
      "refund",
      [req.authorizationRef],
      req.escrowKeyRef
    );
    return { txHash, ledger, from: req.escrowAddress, to: contractId, amountMinor: req.amountMinor, executor: this.kind };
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

export function executorLabel(executor: string): string {
  return executor === "soroban"
    ? "Soroban Escrow Vault contract"
    : "Native escrow rail (real Stellar testnet XLM, pre-contract settlement executor)";
}

export { nativeExecutor, sorobanExecutor, stroopsToXlm };
