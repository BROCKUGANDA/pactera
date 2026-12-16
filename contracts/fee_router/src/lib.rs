//! Fee Router — transparent settlement fees.
//!
//! Quotes a settlement amount split into (fee, net). The fee basis points are
//! set by the admin and HARD-CAPPED at 1000 bps (10%) — the on-chain mirror of
//! the platform's pre-transaction fee disclosure. Fee changes are timelocked:
//! a new rate is scheduled 1000 ledgers out so in-flight settlements always
//! price under the rate disclosed when they were authorized. `quote_split` is
//! a pure view — quoting never mutates state, and the vault moves the fee to
//! the treasury itself.

#![no_std]
extern crate alloc;
use pacterra_common::{checked_mul, checked_sub, PacterraError};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Treasury,
    /// Currently effective fee in basis points.
    FeeBps,
    /// Scheduled fee change (timelock).
    PendingFee,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingFee {
    pub fee_bps: i128,
    pub effective_ledger: u32,
}

/// Fee ceiling: 1000 basis points = 10%.
pub const FEE_CAP_BPS: i128 = 1_000;
/// Ledgers between scheduling a fee change and it taking effect.
pub const FEE_TIMELOCK_LEDGERS: u32 = 1_000;

fn touch(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, 100_000, 500_000);
}

fn effective_bps(env: &Env) -> i128 {
    let current: i128 = env.storage().persistent().get(&DataKey::FeeBps).unwrap_or(0);
    if let Some(pending) = env.storage().persistent().get::<DataKey, PendingFee>(&DataKey::PendingFee) {
        if env.ledger().sequence() >= pending.effective_ledger {
            return pending.fee_bps;
        }
    }
    current
}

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
        touch(&env, &DataKey::Admin);
        env.storage().persistent().set(&DataKey::Treasury, &treasury);
        touch(&env, &DataKey::Treasury);
        env.storage().persistent().set(&DataKey::FeeBps, &0i128);
        touch(&env, &DataKey::FeeBps);
        env.events().publish(("initialized",), (admin, treasury));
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

    /// Schedule a fee change (admin-only, capped). Takes effect 1000 ledgers
    /// from now; until then quotes keep using the current effective rate.
    pub fn set_fee_bps(env: Env, caller: Address, fee_bps: i128) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        if fee_bps < 0 || fee_bps > FEE_CAP_BPS {
            return Err(PacterraError::FeeTooHigh);
        }
        let effective = env
            .ledger()
            .sequence()
            .checked_add(FEE_TIMELOCK_LEDGERS)
            .ok_or(PacterraError::Overflow)?;
        let pending = PendingFee { fee_bps, effective_ledger: effective };
        env.storage().persistent().set(&DataKey::PendingFee, &pending);
        touch(&env, &DataKey::PendingFee);
        env.events().publish(("fee_scheduled",), (fee_bps, effective));
        Ok(())
    }

    /// Pure quote: split `amount` into (fee, net) at the currently effective
    /// rate. No storage writes — safe to call from simulation.
    pub fn quote_split(env: Env, amount: i128) -> Result<(i128, i128), PacterraError> {
        if amount <= 0 {
            return Err(PacterraError::InvalidAmount);
        }
        let bps = effective_bps(&env);
        let fee = checked_mul(amount, bps)? / 10_000i128;
        let net = checked_sub(amount, fee)?;
        Ok((fee, net))
    }

    /// Currently effective fee in basis points (a scheduled change counts
    /// only once its effective ledger is reached).
    pub fn fee_bps(env: Env) -> i128 {
        effective_bps(&env)
    }

    pub fn admin(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)
    }

    pub fn treasury(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Treasury).ok_or(PacterraError::NotFound)
    }
}

#[cfg(test)]
mod test;
