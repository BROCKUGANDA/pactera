//! Agreement Registry — the commercial identity anchor.
//!
//! Stores agreement identifiers, participants, configuration references,
//! lifecycle status and version information. Every other contract references
//! agreements by the id registered here, so off-chain commercial truth and
//! on-chain settlement share one identifier space.
//!
//! Authorization model: every privileged function takes an explicit
//! `caller: Address` and calls `require_auth()` on it — the canonical Soroban
//! authentication primitive. The admin is the platform authorization service.

use pacterra_common::{AgreementId, PacterraError, Participants};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, String};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    NextAgreementId,
    Agreement(AgreementId),
    Status(AgreementId),
}

/// Lifecycle status mirrors the platform's agreement state machine.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Draft = 0,
    Active = 1,
    Funded = 2,
    Settling = 3,
    Completed = 4,
    Expired = 5,
    Cancelled = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Agreement {
    pub participants: Participants,
    /// Off-chain canonical configuration hash (JSON snapshot of the agreement).
    pub config_hash: String,
    pub version: u32,
    pub registered_ledger: u32,
}

#[contract]
pub struct AgreementRegistry;

#[contractimpl]
impl AgreementRegistry {
    /// Initialize with the platform authorization service as admin.
    pub fn init(env: Env, admin: Address) -> Result<(), PacterraError> {
        if env.storage().persistent().has(&DataKey::Admin) {
            return Err(PacterraError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().persistent().set(&DataKey::Admin, &admin);
        env.storage().persistent().set(&DataKey::NextAgreementId, &1u32);
        env.events().publish(("registry_initialized",), (admin,));
        Ok(())
    }

    /// Register a new agreement. Admin-only: the platform records an agreement
    /// whose participants have accepted off-chain.
    pub fn register_agreement(
        env: Env,
        caller: Address,
        participants: Participants,
        config_hash: String,
    ) -> Result<AgreementId, PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }

        let id: AgreementId = env
            .storage()
            .persistent()
            .get(&DataKey::NextAgreementId)
            .ok_or(PacterraError::NotInitialized)?;
        env.storage().persistent().set(&DataKey::NextAgreementId, &(id + 1));

        let record = Agreement {
            participants: participants.clone(),
            config_hash,
            version: 1,
            registered_ledger: env.ledger().sequence(),
        };
        env.storage().persistent().set(&DataKey::Agreement(id), &record);
        env.storage().persistent().set(&DataKey::Status(id), &Status::Draft);
        env.events().publish(("agreement_registered",), (id, participants.buyer.clone(), participants.supplier.clone()));
        Ok(id)
    }

    /// Amend the configuration hash and bump the version. Admin-only; the
    /// platform requires participant re-acceptance before amending.
    pub fn amend(env: Env, caller: Address, agreement_id: AgreementId, new_config_hash: String) -> Result<u32, PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut record: Agreement = env
            .storage()
            .persistent()
            .get(&DataKey::Agreement(agreement_id))
            .ok_or(PacterraError::NotFound)?;
        record.config_hash = new_config_hash.clone();
        record.version += 1;
        env.storage().persistent().set(&DataKey::Agreement(agreement_id), &record);
        env.events().publish(("agreement_amended",), (agreement_id, record.version));
        Ok(record.version)
    }

    /// Lifecycle transition. Authorized callers: admin or a recorded
    /// participant. Transitions are forward-only — reversal is impossible.
    pub fn set_status(env: Env, caller: Address, agreement_id: AgreementId, status: Status) -> Result<(), PacterraError> {
        caller.require_auth();
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        let record: Agreement = env
            .storage()
            .persistent()
            .get(&DataKey::Agreement(agreement_id))
            .ok_or(PacterraError::NotFound)?;

        let is_participant = caller == record.participants.buyer
            || caller == record.participants.supplier
            || record.participants.verifier.as_ref() == Some(&caller);
        if caller != admin && !is_participant {
            return Err(PacterraError::Unauthorized);
        }

        let current: Status = env
            .storage()
            .persistent()
            .get(&DataKey::Status(agreement_id))
            .ok_or(PacterraError::NotFound)?;
        // Forward-only: any transition to an equal-or-lower ordinal is rejected.
        if (status as u32) <= (current as u32) {
            return Err(PacterraError::InvalidState);
        }

        env.storage().persistent().set(&DataKey::Status(agreement_id), &status);
        env.events().publish(("agreement_status",), (agreement_id, status as u32));
        Ok(())
    }

    pub fn get_agreement(env: Env, agreement_id: AgreementId) -> Result<Agreement, PacterraError> {
        env.storage().persistent().get(&DataKey::Agreement(agreement_id)).ok_or(PacterraError::NotFound)
    }

    pub fn get_status(env: Env, agreement_id: AgreementId) -> Result<Status, PacterraError> {
        env.storage().persistent().get(&DataKey::Status(agreement_id)).ok_or(PacterraError::NotFound)
    }

    /// Admin getter for cross-contract authorization wiring.
    pub fn admin(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)
    }
}

#[cfg(test)]
mod test;
