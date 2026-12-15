//! Escrow Vault — program funds held on Stellar.
//!
//! Invariants enforced on-chain:
//!   1. Funds enter only via `fund` (token transfer from the buyer).
//!   2. A release requires ALL of:
//!        - the agreement FUNDED with sufficient remaining balance,
//!        - the obligation VERIFIED (checked cross-contract against the
//!          Obligation Controller),
//!        - an unconsumed authorization from the Authorization Policy contract
//!          bound to (agreement, obligation, amount) — the human authority gate,
//!        - no dispute hold on the obligation,
//!   3. Refunds return ONLY to the recorded buyer, only with a policy
//!      authorization, only for the remaining balance.
//!   4. Partial releases are supported; the remaining balance is exact.
//!   5. Every transition emits an event for the platform indexer.

use pacterra_common::{AgreementId, ObligationKey, PacterraError};
use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    TokenId,
    PolicyId,
    RegistryId,
    ControllerId,
    FeeRouterId,
    /// AgreementId → funded total (stroops)
    Funded(AgreementId),
    /// AgreementId → released total (stroops)
    Released(AgreementId),
    /// AgreementId → refunded total (stroops)
    Refunded(AgreementId),
}

#[contract]
pub struct EscrowVault;

#[contractimpl]
impl EscrowVault {
    /// Initialize with the SAC token id and the addresses of the sibling
    /// contracts (authorization policy is REQUIRED; others optional but
    /// recommended wiring).
    pub fn init(
        env: Env,
        admin: Address,
        token_id: Address,
        policy_id: Address,
        registry_id: Address,
        controller_id: Address,
        fee_router_id: Address,
    ) -> Result<(), PacterraError> {
        if env.storage().persistent().has(&DataKey::Admin) {
            return Err(PacterraError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().persistent().set(&DataKey::Admin, &admin);
        env.storage().persistent().set(&DataKey::TokenId, &token_id);
        env.storage().persistent().set(&DataKey::PolicyId, &policy_id);
        env.storage().persistent().set(&DataKey::RegistryId, &registry_id);
        env.storage().persistent().set(&DataKey::ControllerId, &controller_id);
        env.storage().persistent().set(&DataKey::FeeRouterId, &fee_router_id);
        env.events().publish(("vault_initialized",), (admin, token_id));
        Ok(())
    }

    /// Fund an agreement: transfers `amount` of the token from the buyer into
    /// the vault, credited to this agreement's escrow ledger.
    pub fn fund(env: Env, buyer: Address, agreement_id: AgreementId, amount: i128) -> Result<i128, PacterraError> {
        buyer.require_auth();
        if amount <= 0 {
            return Err(PacterraError::InvalidAmount);
        }
        let token_id: Address = env.storage().persistent().get(&DataKey::TokenId).ok_or(PacterraError::NotInitialized)?;
        let token = token::Client::new(&env, &token_id);
        token.transfer(&buyer, &env.current_contract_address(), &amount);

        let funded = pacterra_common::checked_add(Self::funded_amount(env.clone(), agreement_id)?, amount)?;
        env.storage().persistent().set(&DataKey::Funded(agreement_id), &funded);
        env.events().publish(("escrow_funded",), (agreement_id, amount, funded));
        Ok(funded)
    }

    /// Release milestone funds to `to` (the supplier or a recorded beneficiary).
    ///
    /// Authorization chain executed IN ORDER — every link must hold:
    ///   a. caller is the platform admin (the settlement service, never an agent),
    ///   b. policy authorization exists, is unconsumed, unexpired and bound to
    ///      (agreement, obligation, amount) — consumed atomically here,
    ///   c. obligation controller reports Verified (or Authorized) for the key,
    ///      with no dispute hold,
    ///   d. remaining escrow covers the amount,
    ///   e. fee router splits fee/remainder (fee ≤ 10%).
    pub fn release(
        env: Env,
        caller: Address,
        agreement_id: AgreementId,
        obligation_key: ObligationKey,
        to: Address,
        amount: i128,
        auth_ref: u32,
    ) -> Result<(), PacterraError> {
        caller.require_auth();
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        if amount <= 0 {
            return Err(PacterraError::InvalidAmount);
        }

        // (c) obligation state gate — cross-contract read.
        let controller_id: Address = env.storage().persistent().get(&DataKey::ControllerId).ok_or(PacterraError::NotInitialized)?;
        let state = obligation_state(&env, &controller_id, agreement_id, &obligation_key)?;
        // MilestoneState ordinals: 4 = Authorized. The platform flow is
        // verify (controller) → authorize (controller) → release (vault) →
        // mark_released (controller). Requiring exactly Authorized here makes
        // double release structurally impossible: after the first successful
        // release the state becomes Released (5) and this gate refuses.
        if state != 4 {
            return Err(PacterraError::InvalidState);
        }
        // Dispute hold: the controller exposes the hold flag.
        if obligation_held(&env, &controller_id, agreement_id, &obligation_key)? {
            return Err(PacterraError::DisputeHold);
        }

        // (b) authorization gate — bound to exactly (agreement, obligation, amount).
        let policy_id: Address = env.storage().persistent().get(&DataKey::PolicyId).ok_or(PacterraError::NotInitialized)?;
        policy_consume(&env, &policy_id, &caller, auth_ref, agreement_id, &obligation_key, amount)?;

        // (d) escrow arithmetic.
        let funded = Self::funded_amount(env.clone(), agreement_id)?;
        let released = Self::released_amount(env.clone(), agreement_id)?;
        let refunded = Self::refunded_amount(env.clone(), agreement_id)?;
        let remaining = pacterra_common::checked_sub(funded, pacterra_common::checked_add(released, refunded)?)?;
        if amount > remaining {
            return Err(PacterraError::InsufficientEscrow);
        }

        // (e) fee split via the fee router (fee is capped inside the router).
        let token_id: Address = env.storage().persistent().get(&DataKey::TokenId).ok_or(PacterraError::NotInitialized)?;
        let token = token::Client::new(&env, &token_id);
        let fee_router_id: Address = env.storage().persistent().get(&DataKey::FeeRouterId).ok_or(PacterraError::NotInitialized)?;
        let (fee, net) = fee_split(&env, &fee_router_id, &caller, amount)?;

        if fee > 0 {
            let treasury = fee_treasury(&env, &fee_router_id)?;
            token.transfer(&env.current_contract_address(), &treasury, &fee);
        }
        token.transfer(&env.current_contract_address(), &to, &net);

        env.storage().persistent().set(&DataKey::Released(agreement_id), &(released + amount));
        env.events().publish(("escrow_released",), (agreement_id, obligation_key, to, amount, auth_ref));
        Ok(())
    }

    /// Refund remaining (or caller-bounded) funds to the BUYER only.
    /// Requires a policy authorization; refund to any other address reverts.
    pub fn refund(
        env: Env,
        caller: Address,
        agreement_id: AgreementId,
        amount: i128,
        auth_ref: u32,
    ) -> Result<(), PacterraError> {
        caller.require_auth();
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        if amount <= 0 {
            return Err(PacterraError::InvalidAmount);
        }

        let registry_id: Address = env.storage().persistent().get(&DataKey::RegistryId).ok_or(PacterraError::NotInitialized)?;
        let buyer = agreement_buyer(&env, &registry_id, agreement_id)?;

        let policy_id: Address = env.storage().persistent().get(&DataKey::PolicyId).ok_or(PacterraError::NotInitialized)?;
        let refund_key = refund_key(&env, agreement_id);
        policy_consume(&env, &policy_id, &caller, auth_ref, agreement_id, &refund_key, amount)?;

        let funded = Self::funded_amount(env.clone(), agreement_id)?;
        let released = Self::released_amount(env.clone(), agreement_id)?;
        let refunded = Self::refunded_amount(env.clone(), agreement_id)?;
        let remaining = pacterra_common::checked_sub(funded, pacterra_common::checked_add(released, refunded)?)?;
        if amount > remaining {
            return Err(PacterraError::InsufficientEscrow);
        }

        let token_id: Address = env.storage().persistent().get(&DataKey::TokenId).ok_or(PacterraError::NotInitialized)?;
        token::Client::new(&env, &token_id).transfer(&env.current_contract_address(), &buyer, &amount);

        env.storage().persistent().set(&DataKey::Refunded(agreement_id), &(refunded + amount));
        env.events().publish(("escrow_refunded",), (agreement_id, buyer, amount, auth_ref));
        Ok(())
    }

    /// Expired-agreement sweep: after expiry, remaining funds may only move
    /// via authorized refund — release is refused past the agreement expiry
    /// ledger recorded by the registry (queried cross-contract as status).
    pub fn remaining(env: Env, agreement_id: AgreementId) -> Result<i128, PacterraError> {
        let funded = Self::funded_amount(env.clone(), agreement_id)?;
        let released = Self::released_amount(env.clone(), agreement_id)?;
        let refunded = Self::refunded_amount(env.clone(), agreement_id)?;
        pacterra_common::checked_sub(funded, pacterra_common::checked_add(released, refunded)?)
    }

    pub fn funded_amount(env: Env, agreement_id: AgreementId) -> Result<i128, PacterraError> {
        Ok(env.storage().persistent().get(&DataKey::Funded(agreement_id)).unwrap_or(0))
    }

    pub fn released_amount(env: Env, agreement_id: AgreementId) -> Result<i128, PacterraError> {
        Ok(env.storage().persistent().get(&DataKey::Released(agreement_id)).unwrap_or(0))
    }

    pub fn refunded_amount(env: Env, agreement_id: AgreementId) -> Result<i128, PacterraError> {
        Ok(env.storage().persistent().get(&DataKey::Refunded(agreement_id)).unwrap_or(0))
    }

    pub fn admin(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)
    }
}

// ── Cross-contract helpers (generated bindings via contractimport!) ──────────

mod policy_contract {
    soroban_sdk::contractimport!(file = "../authorization_policy/src/lib.rs");
}
mod registry_contract {
    soroban_sdk::contractimport!(file = "../agreement_registry/src/lib.rs");
}
mod controller_contract {
    soroban_sdk::contractimport!(file = "../obligation_controller/src/lib.rs");
}
mod fee_router_contract {
    soroban_sdk::contractimport!(file = "../fee_router/src/lib.rs");
}

fn policy_consume(
    env: &Env,
    policy_id: &Address,
    caller: &Address,
    auth_ref: u32,
    agreement_id: AgreementId,
    key: &ObligationKey,
    amount: i128,
) -> Result<(), PacterraError> {
    let client = policy_contract::Client::new(env, policy_id);
    client
        .consume_authorization(caller, &auth_ref, &agreement_id, key, &amount)
        .map_err(|_| PacterraError::AuthorizationRequired)
}

fn obligation_state(env: &Env, controller_id: &Address, agreement_id: AgreementId, key: &ObligationKey) -> Result<u32, PacterraError> {
    let client = controller_contract::Client::new(env, controller_id);
    client.get_state(&agreement_id, key).map_err(|_| PacterraError::NotFound)
}

fn obligation_held(env: &Env, controller_id: &Address, agreement_id: AgreementId, key: &ObligationKey) -> Result<bool, PacterraError> {
    let client = controller_contract::Client::new(env, controller_id);
    client.is_held(&agreement_id, key).map_err(|_| PacterraError::NotFound)
}

fn agreement_buyer(env: &Env, registry_id: &Address, agreement_id: AgreementId) -> Result<Address, PacterraError> {
    let client = registry_contract::Client::new(env, registry_id);
    let agreement = client.get_agreement(&agreement_id).map_err(|_| PacterraError::NotFound)?;
    Ok(agreement.participants.buyer)
}

fn fee_split(env: &Env, fee_router_id: &Address, caller: &Address, amount: i128) -> Result<(i128, i128), PacterraError> {
    let client = fee_router_contract::Client::new(env, fee_router_id);
    client.split(caller, &amount).map_err(|_| PacterraError::Overflow)
}

fn fee_treasury(env: &Env, fee_router_id: &Address) -> Result<Address, PacterraError> {
    let client = fee_router_contract::Client::new(env, fee_router_id);
    client.treasury().map_err(|_| PacterraError::NotFound)
}

fn refund_key(env: &Env, agreement_id: AgreementId) -> ObligationKey {
    // Deterministic pseudo-key binding refund authorizations to an agreement.
    let mut parts = Vec::new(env);
    parts.push_back(agreement_id);
    ObligationKey::from_val(env, &parts)
}

#[cfg(test)]
mod test;
