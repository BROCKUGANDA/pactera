//! Authorization Policy — the financial authority gate.
//!
//! THE HARD RULE of PACTERRA on-chain: money-moving functions in the escrow
//! vault REQUIRE a recorded, unconsumed, unexpired authorization matching
//! (agreement, obligation, amount). Authorizations are recorded ONLY by the
//! platform admin (the off-chain human approval workflow). An AI agent — or
//! any other caller — can never create one, consume one for the wrong amount,
//! or consume one twice.
//!
//! Authorization references are monotonically increasing u32 sequence numbers —
//! opaque to callers, deterministic, and cheap to store and log.

use pacterra_common::{AgreementId, ObligationKey, PacterraError, ReleaseAuthorization};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    /// auth_ref (u32 sequence) → ReleaseAuthorization
    Authorization(u32),
    /// Authorization refs recorded per agreement, in order.
    AgreementAuthorizations(AgreementId),
    NextSeq,
}

#[contract]
pub struct AuthorizationPolicy;

#[contractimpl]
impl AuthorizationPolicy {
    pub fn init(env: Env, admin: Address) -> Result<(), PacterraError> {
        if env.storage().persistent().has(&DataKey::Admin) {
            return Err(PacterraError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().persistent().set(&DataKey::Admin, &admin);
        env.storage().persistent().set(&DataKey::NextSeq, &1u32);
        env.events().publish(("policy_initialized",), (admin,));
        Ok(())
    }

    /// Record a human-approved authorization. Admin-only. The approver is an
    /// identified human principal recorded by the platform (never an agent).
    pub fn record_authorization(
        env: Env,
        caller: Address,
        agreement_id: AgreementId,
        obligation_key: ObligationKey,
        approver: Address,
        amount: i128,
        ttl_ledgers: u32,
    ) -> Result<u32, PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        if amount <= 0 {
            return Err(PacterraError::InvalidAmount);
        }
        if ttl_ledgers == 0 || ttl_ledgers > 400_000 {
            return Err(PacterraError::InvalidAmount);
        }

        let seq: u32 = env.storage().persistent().get(&DataKey::NextSeq).ok_or(PacterraError::NotInitialized)?;
        env.storage().persistent().set(&DataKey::NextSeq, &(seq + 1));

        let auth = ReleaseAuthorization {
            agreement_id,
            obligation_key: obligation_key.clone(),
            auth_ref: seq,
            approver,
            amount,
            expiry_ledger: env.ledger().sequence() + ttl_ledgers,
            consumed: false,
        };
        env.storage().persistent().set(&DataKey::Authorization(seq), &auth);

        let mut list: Vec<u32> = env
            .storage()
            .persistent()
            .get(&DataKey::AgreementAuthorizations(agreement_id))
            .unwrap_or_else(|| Vec::new(&env));
        list.push_back(seq);
        env.storage().persistent().set(&DataKey::AgreementAuthorizations(agreement_id), &list);

        env.events().publish(("authorization_recorded",), (agreement_id, obligation_key, seq, amount));
        Ok(seq)
    }

    /// Consume an authorization — called by the platform admin on behalf of the
    /// escrow flow during release. Single-use; replay is rejected; expiry and
    /// (agreement, obligation, amount) binding are enforced.
    pub fn consume_authorization(
        env: Env,
        caller: Address,
        auth_ref: u32,
        agreement_id: AgreementId,
        obligation_key: ObligationKey,
        amount: i128,
    ) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }

        let mut auth: ReleaseAuthorization = env
            .storage()
            .persistent()
            .get(&DataKey::Authorization(auth_ref))
            .ok_or(PacterraError::NotFound)?;

        if auth.consumed {
            return Err(PacterraError::AuthorizationConsumed);
        }
        if env.ledger().sequence() > auth.expiry_ledger {
            return Err(PacterraError::AuthorizationExpired);
        }
        if auth.agreement_id != agreement_id
            || auth.obligation_key != obligation_key
            || auth.amount != amount
        {
            return Err(PacterraError::AuthorizationMismatch);
        }

        auth.consumed = true;
        env.storage().persistent().set(&DataKey::Authorization(auth_ref), &auth);
        env.events().publish(("authorization_consumed",), (agreement_id, obligation_key, auth_ref));
        Ok(())
    }

    /// Revoke an unconsumed authorization (admin-only) — e.g. when a dispute opens.
    pub fn revoke(env: Env, caller: Address, auth_ref: u32) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut auth: ReleaseAuthorization = env
            .storage()
            .persistent()
            .get(&DataKey::Authorization(auth_ref))
            .ok_or(PacterraError::NotFound)?;
        if auth.consumed {
            return Err(PacterraError::AuthorizationConsumed);
        }
        auth.consumed = true;
        env.storage().persistent().set(&DataKey::Authorization(auth_ref), &auth);
        env.events().publish(("authorization_revoked",), (auth_ref,));
        Ok(())
    }

    pub fn get_authorization(env: Env, auth_ref: u32) -> Result<ReleaseAuthorization, PacterraError> {
        env.storage().persistent().get(&DataKey::Authorization(auth_ref)).ok_or(PacterraError::NotFound)
    }

    pub fn list_authorizations(env: Env, agreement_id: AgreementId) -> Vec<u32> {
        env.storage().persistent().get(&DataKey::AgreementAuthorizations(agreement_id)).unwrap_or_else(|| Vec::new(&env))
    }

    pub fn admin(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)
    }
}

#[cfg(test)]
mod test;
