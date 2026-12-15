//! Fee Router — transparent settlement fees.
//!
//! Splits a settlement amount into (fee, net). The fee basis points are set by
//! the admin and HARD-CAPPED at 1000 bps (10%) — the on-chain mirror of the
//! platform's pre-transaction fee disclosure. The escrow vault calls `split`
//! during release so the payer always pays fee + net to fixed destinations.

use pacterra_common::{PacterraError, checked_mul};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Treasury,
    FeeBps,
    TotalFeesCollected,
}

/// Fee ceiling: 1000 basis points = 10%. The contract refuses higher values —
/// a disclosed-fee guarantee enforced on-chain, not just in UI copy.
pub const FEE_CAP_BPS: i128 = 1_000;

#[contract]
pub struct FeeRouter;

#[contractimpl]
impl FeeRouter {
    pub fn init(env: Env, admin: Address, treasury: Address) -> Result<(), PacterraError> {
        if env.storage().persistent().has(&DataKey::Admin) {
            return Err(PacterraError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().persistent().set(&DataKey::Admin, &admin);
        env.storage().persistent().set(&DataKey::Treasury, &treasury);
        env.storage().persistent().set(&DataKey::FeeBps, &0i128);
        env.storage().persistent().set(&DataKey::TotalFeesCollected, &0i128);
        Ok(())
    }

    /// Set the fee in basis points (admin-only, capped).
    pub fn set_fee_bps(env: Env, caller: Address, fee_bps: i128) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        if fee_bps < 0 || fee_bps > FEE_CAP_BPS {
            return Err(PacterraError::FeeTooHigh);
        }
        env.storage().persistent().set(&DataKey::FeeBps, &fee_bps);
        env.events().publish(("fee_updated",), (fee_bps,));
        Ok(())
    }

    /// Split `amount` into (fee, net). Callable by the escrow vault (the admin
    /// authenticates on its behalf during release).
    pub fn split(env: Env, caller: Address, amount: i128) -> Result<(i128, i128), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        if amount <= 0 {
            return Err(PacterraError::InvalidAmount);
        }
        let bps: i128 = env.storage().persistent().get(&DataKey::FeeBps).unwrap_or(0);
        let fee = checked_mul(amount, bps)? / 10_000i128;
        let net = pacterra_common::checked_sub(amount, fee)?;
        if fee > 0 {
            let collected: i128 = env.storage().persistent().get(&DataKey::TotalFeesCollected).unwrap_or(0);
            env.storage().persistent().set(&DataKey::TotalFeesCollected, &(collected + fee));
        }
        Ok((fee, net))
    }

    pub fn fee_bps(env: Env) -> i128 {
        env.storage().persistent().get(&DataKey::FeeBps).unwrap_or(0)
    }

    pub fn treasury(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Treasury).ok_or(PacterraError::NotFound)
    }

    pub fn total_fees_collected(env: Env) -> i128 {
        env.storage().persistent().get(&DataKey::TotalFeesCollected).unwrap_or(0)
    }
}

#[cfg(test)]
mod test;
