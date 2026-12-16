//! Escrow Vault — program funds held on Stellar.
//!
//! Invariants enforced on-chain:
//!   1. Funds enter only via `fund` (token transfer from the recorded buyer,
//!      only while the agreement is Draft/Funded).
//!   2. A release requires ALL of:
//!        - no dispute hold on the obligation (checked before the state gate,
//!          so a held Authorized obligation fails `DisputeHold`),
//!        - the obligation Authorized in the Obligation Controller,
//!        - `to` == the recorded supplier,
//!        - cumulative released-for ≤ the controller-recorded allocation,
//!        - an unconsumed authorization from the Authorization Policy contract
//!          bound to (agreement, obligation, amount) — consumed atomically here,
//!        - the controller marks the obligation Released in THIS transaction,
//!          before any token moves (a failed transfer reverts everything),
//!        - remaining escrow covers the amount.
//!   3. Refunds return ONLY to the recorded buyer, bound to a real obligation
//!      key, only with a policy authorization, only for the remaining balance.
//!   4. Every transition emits an event for the platform indexer.

#![no_std]
extern crate alloc;
use pacterra_common::{checked_add, checked_sub, AgreementId, ObligationKey, PacterraError};
use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env, IntoVal, TryFromVal, Val};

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
    /// (AgreementId, obligation) → released total against its allocation
    ReleasedFor(AgreementId, ObligationKey),
}

fn touch(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, 100_000, 500_000);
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
        touch(&env, &DataKey::Admin);
        env.storage().persistent().set(&DataKey::TokenId, &token_id);
        touch(&env, &DataKey::TokenId);
        env.storage().persistent().set(&DataKey::PolicyId, &policy_id);
        touch(&env, &DataKey::PolicyId);
        env.storage().persistent().set(&DataKey::RegistryId, &registry_id);
        touch(&env, &DataKey::RegistryId);
        env.storage().persistent().set(&DataKey::ControllerId, &controller_id);
        touch(&env, &DataKey::ControllerId);
        env.storage().persistent().set(&DataKey::FeeRouterId, &fee_router_id);
        touch(&env, &DataKey::FeeRouterId);
        env.events().publish(("initialized",), (admin.clone(), token_id.clone()));
        env.events().publish(("vault_initialized",), (admin, token_id));
        Ok(())
    }

    /// Rotate the admin (current admin acts; the new admin must sign too).
    pub fn set_admin(env: Env, caller: Address, new_admin: Address) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        new_admin.require_auth();
        env.storage().persistent().set(&DataKey::Admin, &new_admin);
        touch(&env, &DataKey::Admin);
        env.events().publish(("admin_transferred",), (admin, new_admin));
        Ok(())
    }

    /// Fund an agreement: transfers `amount` of the token from the buyer into
    /// the vault, credited to this agreement's escrow ledger. Only the
    /// recorded buyer may fund, and only while Draft/Funded.
    pub fn fund(env: Env, caller: Address, agreement_id: AgreementId, amount: i128) -> Result<i128, PacterraError> {
        caller.require_auth();
        if amount <= 0 {
            return Err(PacterraError::InvalidAmount);
        }
        let registry_id: Address = env.storage().persistent().get(&DataKey::RegistryId).ok_or(PacterraError::NotInitialized)?;
        let agreement = registry_agreement(&env, &registry_id, agreement_id)?;
        if caller != agreement.participants.buyer {
            return Err(PacterraError::Unauthorized);
        }
        let status = registry_status(&env, &registry_id, agreement_id)?;
        if !matches!(status, registry_contract::Status::Draft | registry_contract::Status::Funded) {
            return Err(PacterraError::InvalidState);
        }
        let token_id: Address = env.storage().persistent().get(&DataKey::TokenId).ok_or(PacterraError::NotInitialized)?;
        let token = token::Client::new(&env, &token_id);
        token.transfer(&caller, &env.current_contract_address(), &amount);

        let funded = checked_add(Self::funded_amount(env.clone(), agreement_id)?, amount)?;
        let key = DataKey::Funded(agreement_id);
        env.storage().persistent().set(&key, &funded);
        touch(&env, &key);
        env.events().publish(("escrow_funded",), (agreement_id, amount, funded));
        Ok(funded)
    }

    /// Release milestone funds to the recorded supplier.
    ///
    /// Authorization chain executed IN ORDER — every link must hold:
    ///   a. caller is the platform admin (the settlement service, never an agent),
    ///   b. no dispute hold (before the state gate → `DisputeHold`),
    ///   c. obligation state == Authorized, `to` == supplier,
    ///      released-for + amount ≤ allocation,
    ///   d. policy authorization bound to (agreement, obligation, amount) —
    ///      consumed atomically here,
    ///   e. controller marks Released in this transaction (double-release
    ///      defence: after success the state gate refuses a second release),
    ///   f. remaining escrow covers the amount; fee quoted by the fee router,
    ///      fee → treasury, net → supplier.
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

        let registry_id: Address = env.storage().persistent().get(&DataKey::RegistryId).ok_or(PacterraError::NotInitialized)?;
        let agreement = registry_agreement(&env, &registry_id, agreement_id)?;
        let status = registry_status(&env, &registry_id, agreement_id)?;
        if matches!(status, registry_contract::Status::Cancelled | registry_contract::Status::Expired) {
            return Err(PacterraError::InvalidState);
        }

        // (b) dispute hold BEFORE the state gate, so an Authorized-but-held
        // obligation fails DisputeHold rather than InvalidState.
        let controller_id: Address = env.storage().persistent().get(&DataKey::ControllerId).ok_or(PacterraError::NotInitialized)?;
        if obligation_held(&env, &controller_id, agreement_id, &obligation_key)? {
            return Err(PacterraError::DisputeHold);
        }
        // (c) state gate.
        if obligation_state(&env, &controller_id, agreement_id, &obligation_key)? != 4 {
            return Err(PacterraError::InvalidState);
        }
        // (c) beneficiary pin.
        if to != agreement.participants.supplier {
            return Err(PacterraError::Unauthorized);
        }
        // (c) allocation cap (cumulative per obligation).
        let obligation = obligation_record(&env, &controller_id, agreement_id, &obligation_key)?;
        let released_for = Self::released_for_amount(env.clone(), agreement_id, obligation_key.clone())?;
        let new_released_for = checked_add(released_for, amount)?;
        if new_released_for > obligation.allocation {
            return Err(PacterraError::OverAllocation);
        }

        // (f) escrow coverage (before consuming anything).
        let funded = Self::funded_amount(env.clone(), agreement_id)?;
        let released = Self::released_amount(env.clone(), agreement_id)?;
        let refunded = Self::refunded_amount(env.clone(), agreement_id)?;
        let remaining = checked_sub(funded, checked_add(released, refunded)?)?;
        if amount > remaining {
            return Err(PacterraError::InsufficientEscrow);
        }

        // (f) fee quote (pure view; fee → treasury, net → supplier).
        let fee_router_id: Address = env.storage().persistent().get(&DataKey::FeeRouterId).ok_or(PacterraError::NotInitialized)?;
        let (fee, net) = fee_quote(&env, &fee_router_id, amount)?;

        // (d) authorization gate — bound to exactly (agreement, obligation, amount).
        let policy_id: Address = env.storage().persistent().get(&DataKey::PolicyId).ok_or(PacterraError::NotInitialized)?;
        policy_consume(&env, &policy_id, &caller, auth_ref, agreement_id, &obligation_key, amount)?;

        // (e) mark Released in the SAME transaction, before any transfer.
        // Soroban atomicity: if a transfer below fails, this reverts too.
        controller_mark_released(&env, &controller_id, &caller, agreement_id, &obligation_key)?;

        let token_id: Address = env.storage().persistent().get(&DataKey::TokenId).ok_or(PacterraError::NotInitialized)?;
        let token = token::Client::new(&env, &token_id);
        if fee > 0 {
            let treasury = fee_treasury(&env, &fee_router_id)?;
            token.transfer(&env.current_contract_address(), &treasury, &fee);
        }
        token.transfer(&env.current_contract_address(), &to, &net);

        let released_key = DataKey::Released(agreement_id);
        env.storage().persistent().set(&released_key, &checked_add(released, amount)?);
        touch(&env, &released_key);
        let rf_key = DataKey::ReleasedFor(agreement_id, obligation_key.clone());
        env.storage().persistent().set(&rf_key, &new_released_for);
        touch(&env, &rf_key);
        env.events().publish(("released",), (agreement_id, obligation_key.clone(), amount, fee));
        env.events().publish(("escrow_released",), (agreement_id, obligation_key, to, amount, auth_ref));
        Ok(())
    }

    /// Refund funds to the BUYER only, bound to a real obligation key.
    /// Requires a policy authorization for (agreement, obligation, amount);
    /// credits the refunded total and decrements released-for (floor 0).
    pub fn refund(
        env: Env,
        caller: Address,
        agreement_id: AgreementId,
        obligation_key: ObligationKey,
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
        let agreement = registry_agreement(&env, &registry_id, agreement_id)?;
        let status = registry_status(&env, &registry_id, agreement_id)?;
        if matches!(status, registry_contract::Status::Cancelled | registry_contract::Status::Expired) {
            return Err(PacterraError::InvalidState);
        }
        let buyer = agreement.participants.buyer.clone();

        let controller_id: Address = env.storage().persistent().get(&DataKey::ControllerId).ok_or(PacterraError::NotInitialized)?;
        if obligation_held(&env, &controller_id, agreement_id, &obligation_key)? {
            return Err(PacterraError::DisputeHold);
        }
        // The obligation must exist — refund authorizations bind to a real key.
        let _ = obligation_record(&env, &controller_id, agreement_id, &obligation_key)?;

        let policy_id: Address = env.storage().persistent().get(&DataKey::PolicyId).ok_or(PacterraError::NotInitialized)?;
        policy_consume(&env, &policy_id, &caller, auth_ref, agreement_id, &obligation_key, amount)?;

        let funded = Self::funded_amount(env.clone(), agreement_id)?;
        let released = Self::released_amount(env.clone(), agreement_id)?;
        let refunded = Self::refunded_amount(env.clone(), agreement_id)?;
        let remaining = checked_sub(funded, checked_add(released, refunded)?)?;
        if amount > remaining {
            return Err(PacterraError::InsufficientEscrow);
        }

        let token_id: Address = env.storage().persistent().get(&DataKey::TokenId).ok_or(PacterraError::NotInitialized)?;
        token::Client::new(&env, &token_id).transfer(&env.current_contract_address(), &buyer, &amount);

        let refunded_key = DataKey::Refunded(agreement_id);
        env.storage().persistent().set(&refunded_key, &checked_add(refunded, amount)?);
        touch(&env, &refunded_key);
        let released_for = Self::released_for_amount(env.clone(), agreement_id, obligation_key.clone())?;
        let new_released_for = if released_for >= amount { released_for - amount } else { 0 };
        let rf_key = DataKey::ReleasedFor(agreement_id, obligation_key.clone());
        env.storage().persistent().set(&rf_key, &new_released_for);
        touch(&env, &rf_key);
        env.events().publish(("refunded",), (agreement_id, obligation_key.clone(), amount));
        env.events().publish(("escrow_refunded",), (agreement_id, obligation_key, buyer, amount, auth_ref));
        Ok(())
    }

    /// Remaining escrowed balance for an agreement.
    pub fn remaining(env: Env, agreement_id: AgreementId) -> Result<i128, PacterraError> {
        let funded = Self::funded_amount(env.clone(), agreement_id)?;
        let released = Self::released_amount(env.clone(), agreement_id)?;
        let refunded = Self::refunded_amount(env.clone(), agreement_id)?;
        checked_sub(funded, checked_add(released, refunded)?)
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

    /// Cumulative released against one obligation's allocation.
    pub fn released_for(env: Env, agreement_id: AgreementId, obligation_key: ObligationKey) -> Result<i128, PacterraError> {
        Self::released_for_amount(env, agreement_id, obligation_key)
    }

    pub fn admin(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)
    }

    fn released_for_amount(env: Env, agreement_id: AgreementId, obligation_key: ObligationKey) -> Result<i128, PacterraError> {
        Ok(env.storage().persistent().get(&DataKey::ReleasedFor(agreement_id, obligation_key)).unwrap_or(0))
    }
}

// ── Cross-contract helpers (generated bindings via contractimport!) ──────────
// Source errors propagate distinctly via the `try_` client variants — no
// catch-all remapping. Only an invoke-level failure (contract missing/aborted
// without a typed error) falls back to the closest typed error.

mod policy_contract {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pacterra_authorization_policy.wasm");
}
mod registry_contract {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pacterra_agreement_registry.wasm");
}
mod controller_contract {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pacterra_obligation_controller.wasm");
}
mod fee_router_contract {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pacterra_fee_router.wasm");
}

/// Convert an imported contract's typed error (a Soroban error code) back to
/// the shared `PacterraError`, falling back when the code is not one of ours.
/// This is how distinct policy/controller/registry codes (consumed, expired,
/// revoked, not-found, ...) propagate unmasked across contracts.
fn contract_err<E: Into<soroban_sdk::Error>>(env: &Env, e: E, fallback: PacterraError) -> PacterraError {
    let err: soroban_sdk::Error = e.into();
    let v: Val = err.into_val(env);
    PacterraError::try_from_val(env, &v).unwrap_or(fallback)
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
    match client.try_consume_authorization(caller, &auth_ref, &agreement_id, key, &amount) {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => Err(PacterraError::AuthorizationRequired),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::AuthorizationRequired)),
        Err(Err(_)) => Err(PacterraError::AuthorizationRequired),
    }
}

fn obligation_state(env: &Env, controller_id: &Address, agreement_id: AgreementId, key: &ObligationKey) -> Result<u32, PacterraError> {
    let client = controller_contract::Client::new(env, controller_id);
    match client.try_get_state(&agreement_id, key) {
        Ok(Ok(s)) => Ok(s),
        Ok(Err(_)) => Err(PacterraError::NotFound),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::NotFound)),
        Err(Err(_)) => Err(PacterraError::NotFound),
    }
}

fn obligation_held(env: &Env, controller_id: &Address, agreement_id: AgreementId, key: &ObligationKey) -> Result<bool, PacterraError> {
    let client = controller_contract::Client::new(env, controller_id);
    match client.try_is_held(&agreement_id, key) {
        Ok(Ok(h)) => Ok(h),
        Ok(Err(_)) => Err(PacterraError::NotFound),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::NotFound)),
        Err(Err(_)) => Err(PacterraError::NotFound),
    }
}

fn obligation_record(
    env: &Env,
    controller_id: &Address,
    agreement_id: AgreementId,
    key: &ObligationKey,
) -> Result<controller_contract::Obligation, PacterraError> {
    let client = controller_contract::Client::new(env, controller_id);
    match client.try_get_obligation(&agreement_id, key) {
        Ok(Ok(o)) => Ok(o),
        Ok(Err(_)) => Err(PacterraError::NotFound),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::NotFound)),
        Err(Err(_)) => Err(PacterraError::NotFound),
    }
}

fn controller_mark_released(
    env: &Env,
    controller_id: &Address,
    caller: &Address,
    agreement_id: AgreementId,
    key: &ObligationKey,
) -> Result<(), PacterraError> {
    let client = controller_contract::Client::new(env, controller_id);
    match client.try_mark_released(caller, &agreement_id, key) {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => Err(PacterraError::InvalidState),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::InvalidState)),
        Err(Err(_)) => Err(PacterraError::InvalidState),
    }
}

fn registry_agreement(
    env: &Env,
    registry_id: &Address,
    agreement_id: AgreementId,
) -> Result<registry_contract::Agreement, PacterraError> {
    let client = registry_contract::Client::new(env, registry_id);
    match client.try_get_agreement(&agreement_id) {
        Ok(Ok(a)) => Ok(a),
        Ok(Err(_)) => Err(PacterraError::NotFound),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::NotFound)),
        Err(Err(_)) => Err(PacterraError::NotFound),
    }
}

fn registry_status(
    env: &Env,
    registry_id: &Address,
    agreement_id: AgreementId,
) -> Result<registry_contract::Status, PacterraError> {
    let client = registry_contract::Client::new(env, registry_id);
    match client.try_get_status(&agreement_id) {
        Ok(Ok(s)) => Ok(s),
        Ok(Err(_)) => Err(PacterraError::NotFound),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::NotFound)),
        Err(Err(_)) => Err(PacterraError::NotFound),
    }
}

fn fee_quote(env: &Env, fee_router_id: &Address, amount: i128) -> Result<(i128, i128), PacterraError> {
    let client = fee_router_contract::Client::new(env, fee_router_id);
    match client.try_quote_split(&amount) {
        Ok(Ok(pair)) => Ok(pair),
        Ok(Err(_)) => Err(PacterraError::Overflow),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::Overflow)),
        Err(Err(_)) => Err(PacterraError::Overflow),
    }
}

fn fee_treasury(env: &Env, fee_router_id: &Address) -> Result<Address, PacterraError> {
    let client = fee_router_contract::Client::new(env, fee_router_id);
    match client.try_treasury() {
        Ok(Ok(t)) => Ok(t),
        Ok(Err(_)) => Err(PacterraError::NotFound),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::NotFound)),
        Err(Err(_)) => Err(PacterraError::NotFound),
    }
}

#[cfg(test)]
mod test;
