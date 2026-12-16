//! Evidence Registry — integrity anchors on-chain.
//!
//! Anchors content hashes (BytesN<32> = SHA-256 digests computed off-chain)
//! per obligation with issuer, timestamp and bundle reference. Stores WHAT was
//! attested and WHO attested it — never the content itself, and never a claim
//! about real-world truth. Integrity ≠ truth; the contract refuses nothing
//! about semantics, it guarantees immutability of the anchoring record.
//!
//! Guarantees:
//!   - duplicate-hash rejection per obligation (tamper-evident dedup),
//!   - revocation with reason (records survive revocation; re-revoking is a
//!     no-op that never overwrites the first reason),
//!   - per-obligation counting for bundle completeness checks,
//!   - every action emits an event for the platform indexer.
//!
//! Anchoring requires the agreement to exist in the registry and the named
//! issuer to sign — the issuer identity is authenticated, not asserted.

#![no_std]
extern crate alloc;
use pacterra_common::{AgreementId, ObligationKey, PacterraError};
use soroban_sdk::{contract, contractimpl, contracttype, Address, BytesN, Env, IntoVal, String, TryFromVal, Val, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    RegistryId,
    /// content_hash → anchored record (global dedup index)
    Anchor(BytesN<32>),
    /// (agreement, obligation) → Vec<content_hash> in anchor order
    ObligationAnchors(AgreementId, ObligationKey),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EvidenceAnchor {
    pub agreement_id: AgreementId,
    pub obligation_key: ObligationKey,
    pub bundle_ref: String,
    pub issuer: Address,
    pub anchored_ledger: u32,
    pub revoked: bool,
    pub revoke_reason: String,
}

fn touch(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, 100_000, 500_000);
}

#[contract]
pub struct EvidenceRegistry;

#[contractimpl]
impl EvidenceRegistry {
    pub fn init(env: Env, admin: Address, registry_id: Address) -> Result<(), PacterraError> {
        if env.storage().persistent().has(&DataKey::Admin) {
            return Err(PacterraError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().persistent().set(&DataKey::Admin, &admin);
        touch(&env, &DataKey::Admin);
        env.storage().persistent().set(&DataKey::RegistryId, &registry_id);
        touch(&env, &DataKey::RegistryId);
        env.events().publish(("initialized",), (admin, registry_id));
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

    /// Anchor one piece of evidence. Admin-authenticated (the platform records
    /// bundles whose issuer signatures were verified off-chain); additionally
    /// the agreement must exist in the registry and the issuer must sign.
    pub fn anchor(
        env: Env,
        caller: Address,
        agreement_id: AgreementId,
        obligation_key: ObligationKey,
        bundle_ref: String,
        issuer: Address,
        content_hash: BytesN<32>,
    ) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        issuer.require_auth();
        let registry_id: Address = env.storage().persistent().get(&DataKey::RegistryId).ok_or(PacterraError::NotInitialized)?;
        let client = registry_contract::Client::new(&env, &registry_id);
        match client.try_get_agreement(&agreement_id) {
            Ok(Ok(_)) => {}
            Ok(Err(_)) | Err(Err(_)) => return Err(PacterraError::NotFound),
            Err(Ok(e)) => return Err(contract_err(&env, e, PacterraError::NotFound)),
        }
        if env.storage().persistent().has(&DataKey::Anchor(content_hash.clone())) {
            return Err(PacterraError::DuplicateEvidence);
        }

        let record = EvidenceAnchor {
            agreement_id,
            obligation_key: obligation_key.clone(),
            bundle_ref: bundle_ref.clone(),
            issuer: issuer.clone(),
            anchored_ledger: env.ledger().sequence(),
            revoked: false,
            revoke_reason: String::from_str(&env, ""),
        };
        env.storage().persistent().set(&DataKey::Anchor(content_hash.clone()), &record);
        touch(&env, &DataKey::Anchor(content_hash.clone()));

        let anchors_key = DataKey::ObligationAnchors(agreement_id, obligation_key.clone());
        let mut list: Vec<BytesN<32>> = env
            .storage()
            .persistent()
            .get(&anchors_key)
            .unwrap_or_else(|| Vec::new(&env));
        list.push_back(content_hash.clone());
        env.storage().persistent().set(&anchors_key, &list);
        touch(&env, &anchors_key);

        env.events().publish(("evidence_anchored",), (agreement_id, obligation_key, issuer, content_hash, bundle_ref));
        Ok(())
    }

    /// Revoke an anchor (admin-only) with a reason — the record is retained.
    /// Idempotent: revoking an already-revoked anchor returns success without
    /// overwriting the original revoke reason.
    pub fn revoke(env: Env, caller: Address, content_hash: BytesN<32>, reason: String) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut record: EvidenceAnchor = env.storage().persistent().get(&DataKey::Anchor(content_hash.clone())).ok_or(PacterraError::NotFound)?;
        if record.revoked {
            return Ok(());
        }
        record.revoked = true;
        record.revoke_reason = reason.clone();
        env.storage().persistent().set(&DataKey::Anchor(content_hash.clone()), &record);
        touch(&env, &DataKey::Anchor(content_hash.clone()));
        env.events().publish(("evidence_revoked",), (content_hash, reason));
        Ok(())
    }

    /// Read an anchor.
    pub fn get_anchor(env: Env, content_hash: BytesN<32>) -> Result<EvidenceAnchor, PacterraError> {
        let r: EvidenceAnchor = env.storage().persistent().get(&DataKey::Anchor(content_hash)).ok_or(PacterraError::NotFound)?;
        if r.revoked {
            return Err(PacterraError::EvidenceRevoked);
        }
        Ok(r)
    }

    /// Read an anchor including revoked ones (audit surface).
    pub fn get_anchor_raw(env: Env, content_hash: BytesN<32>) -> Result<EvidenceAnchor, PacterraError> {
        env.storage().persistent().get(&DataKey::Anchor(content_hash)).ok_or(PacterraError::NotFound)
    }

    pub fn count(env: Env, agreement_id: AgreementId, obligation_key: ObligationKey) -> u32 {
        let anchors: Vec<BytesN<32>> = env
            .storage()
            .persistent()
            .get(&DataKey::ObligationAnchors(agreement_id, obligation_key))
            .unwrap_or_else(|| Vec::new(&env));
        anchors.len()
    }

    pub fn list(env: Env, agreement_id: AgreementId, obligation_key: ObligationKey) -> Vec<BytesN<32>> {
        env.storage().persistent().get(&DataKey::ObligationAnchors(agreement_id, obligation_key)).unwrap_or_else(|| Vec::new(&env))
    }

    pub fn admin(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)
    }
}

/// Convert an imported contract's typed error (a Soroban error code) back to
/// the shared `PacterraError`, falling back when the code is not one of ours.
fn contract_err<E: Into<soroban_sdk::Error>>(env: &Env, e: E, fallback: PacterraError) -> PacterraError {
    let err: soroban_sdk::Error = e.into();
    let v: Val = err.into_val(env);
    PacterraError::try_from_val(env, &v).unwrap_or(fallback)
}

mod registry_contract {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pacterra_agreement_registry.wasm");
}

#[cfg(test)]
mod test;
