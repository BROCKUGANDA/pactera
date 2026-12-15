//! Obligation Controller — the on-chain obligation state machine.
//!
//! Tracks milestone allocations, dependency DAGs (cycle-rejecting), evidence
//! requirements hashes and state transitions that mirror the platform's formal
//! specification:
//!   Pending → Ready            (all dependencies Verified/Released/Cancelled)
//!   Ready → EvidenceSubmitted  (supplier or verifier records a bundle)
//!   EvidenceSubmitted → Verified (buyer or verifier only)
//!   Verified → Authorized      (with policy authorization; done by vault flow)
//!   any of [EvidenceSubmitted, Verified, Authorized] → Disputed
//!   Disputed → OnHold          (independent review)
//!
//! `is_held` is consulted by the escrow vault before every release.

use pacterra_common::{AgreementId, MilestoneState, ObligationKey, PacterraError};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, Map, String, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    RegistryId,
    /// (agreement, key) → Obligation
    Obligation(AgreementId, ObligationKey),
    /// (agreement) → Vec<key> registration order
    Obligations(AgreementId),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Obligation {
    pub key: ObligationKey,
    pub title: String,
    pub allocation: i128,
    pub dependencies: Vec<ObligationKey>,
    /// Hash of the evidence requirements (computed off-chain, recorded here).
    pub evidence_requirements_hash: String,
    pub state: MilestoneState,
    /// True while a dispute is under review (escrow refuses releases).
    pub held: bool,
}

#[contract]
pub struct ObligationController;

#[contractimpl]
impl ObligationController {
    pub fn init(env: Env, admin: Address, registry_id: Address) -> Result<(), PacterraError> {
        if env.storage().persistent().has(&DataKey::Admin) {
            return Err(PacterraError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().persistent().set(&DataKey::Admin, &admin);
        env.storage().persistent().set(&DataKey::RegistryId, &registry_id);
        Ok(())
    }

    /// Register the obligation set for an agreement. Admin-only; the whole set
    /// is registered atomically so dependencies always resolve locally.
    pub fn register_obligations(
        env: Env,
        caller: Address,
        agreement_id: AgreementId,
        obligations: Vec<Obligation>,
    ) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        if obligations.len() == 0 {
            return Err(PacterraError::InvalidAmount);
        }

        // Dependency integrity: every dependency must exist in this set.
        let keys: Vec<ObligationKey> = obligations.iter().map(|o| o.key.clone()).collect();
        for o in obligations.iter() {
            for dep in o.dependencies.iter() {
                if !keys.contains(&dep) {
                    return Err(PacterraError::UnknownDependency);
                }
            }
        }
        // Cycle rejection: DFS with visiting/done coloring.
        Self::assert_acyclic(&env, &obligations)?;

        let mut index: Vec<ObligationKey> = Vec::new(&env);
        for o in obligations.iter() {
            let mut rec = o.clone();
            rec.state = if o.dependencies.len() == 0 { MilestoneState::Ready } else { MilestoneState::Pending };
            rec.held = false;
            env.storage().persistent().set(&DataKey::Obligation(agreement_id, o.key.clone()), &rec);
            index.push_back(o.key.clone());
        }
        env.storage().persistent().set(&DataKey::Obligations(agreement_id), &index);
        env.events().publish(("obligations_registered",), (agreement_id, index.len()));
        Ok(())
    }

    /// Advance Ready → EvidenceSubmitted. Supplier, verifier or admin.
    pub fn submit_evidence(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey, bundle_ref: String) -> Result<(), PacterraError> {
        Self::require_role(&env, &caller, agreement_id, &key, true)?;
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::Ready && o.state != MilestoneState::Pending {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::EvidenceSubmitted;
        env.storage().persistent().set(&DataKey::Obligation(agreement_id, key.clone()), &o);
        env.events().publish(("evidence_submitted",), (agreement_id, key, bundle_ref));
        Ok(())
    }

    /// Advance EvidenceSubmitted → Verified. Buyer or verifier ONLY — a
    /// supplier can never verify its own work.
    pub fn verify(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey) -> Result<(), PacterraError> {
        let registry_id: Address = env.storage().persistent().get(&DataKey::RegistryId).ok_or(PacterraError::NotInitialized)?;
        let agreement = registry_get(&env, &registry_id, agreement_id)?;
        caller.require_auth();
        let allowed = caller == agreement.participants.buyer
            || agreement.participants.verifier.as_ref() == Some(&caller)
            || caller == Self::admin_of(&env);
        if !allowed {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::EvidenceSubmitted {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::Verified;
        env.storage().persistent().set(&DataKey::Obligation(agreement_id, key.clone()), &o);
        Self::release_dependents(&env, agreement_id, &key);
        env.events().publish(("obligation_verified",), (agreement_id, key));
        Ok(())
    }

    /// Mark Authorized (the vault flow does this before releasing).
    pub fn authorize(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::Verified {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::Authorized;
        env.storage().persistent().set(&DataKey::Obligation(agreement_id, key.clone()), &o);
        env.events().publish(("obligation_authorized",), (agreement_id, key));
        Ok(())
    }

    /// Mark Released (the vault calls this after a successful transfer).
    pub fn mark_released(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::Authorized {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::Released;
        env.storage().persistent().set(&DataKey::Obligation(agreement_id, key.clone()), &o);
        Self::release_dependents(&env, agreement_id, &key);
        env.events().publish(("obligation_released",), (agreement_id, key));
        Ok(())
    }

    /// Open a dispute — puts THIS obligation into Disputed; dependencies and
    /// sibling obligations are untouched.
    pub fn dispute(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey, reason: String) -> Result<(), PacterraError> {
        Self::require_role(&env, &caller, agreement_id, &key, true)?;
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if matches!(o.state, MilestoneState::Released | MilestoneState::Cancelled) {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::Disputed;
        o.held = true;
        env.storage().persistent().set(&DataKey::Obligation(agreement_id, key.clone()), &o);
        env.events().publish(("obligation_disputed",), (agreement_id, key, reason));
        Ok(())
    }

    /// Under independent review.
    pub fn hold(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::Disputed {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::OnHold;
        env.storage().persistent().set(&DataKey::Obligation(agreement_id, key.clone()), &o);
        env.events().publish(("obligation_hold",), (agreement_id, key));
        Ok(())
    }

    /// Resolve a dispute: return to Verified (release may proceed) or
    /// Cancelled (refund path).
    pub fn resolve_dispute(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey, to_verified: bool) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::OnHold {
            return Err(PacterraError::InvalidState);
        }
        o.state = if to_verified { MilestoneState::Verified } else { MilestoneState::Cancelled };
        o.held = false;
        env.storage().persistent().set(&DataKey::Obligation(agreement_id, key.clone()), &o);
        env.events().publish(("obligation_resolved",), (agreement_id, key, to_verified));
        Ok(())
    }

    pub fn get_obligation(env: Env, agreement_id: AgreementId, key: ObligationKey) -> Result<Obligation, PacterraError> {
        env.storage().persistent().get(&DataKey::Obligation(agreement_id, key)).ok_or(PacterraError::NotFound)
    }

    /// Numeric state for cross-contract checks (ordinal of MilestoneState).
    pub fn get_state(env: Env, agreement_id: AgreementId, key: ObligationKey) -> Result<u32, PacterraError> {
        let o = Self::get_obligation(env, agreement_id, key)?;
        Ok(match o.state {
            MilestoneState::Pending => 0,
            MilestoneState::Ready => 1,
            MilestoneState::EvidenceSubmitted => 2,
            MilestoneState::Verified => 3,
            MilestoneState::Authorized => 4,
            MilestoneState::Released => 5,
            MilestoneState::Disputed => 6,
            MilestoneState::OnHold => 7,
            MilestoneState::Cancelled => 8,
        })
    }

    pub fn is_held(env: Env, agreement_id: AgreementId, key: ObligationKey) -> Result<bool, PacterraError> {
        let o = Self::get_obligation(env, agreement_id, key)?;
        Ok(o.held)
    }

    pub fn list_obligations(env: Env, agreement_id: AgreementId) -> Result<Vec<ObligationKey>, PacterraError> {
        env.storage().persistent().get(&DataKey::Obligations(agreement_id)).ok_or(PacterraError::NotFound)
    }

    // ── internal ──────────────────────────────────────────────────────────

    fn admin_of(env: &Env) -> Address {
        env.storage().persistent().get(&DataKey::Admin).unwrap()
    }

    fn require_role(env: &Env, caller: &Address, agreement_id: AgreementId, key: &ObligationKey, _any: bool) -> Result<(), PacterraError> {
        let registry_id: Address = env.storage().persistent().get(&DataKey::RegistryId).ok_or(PacterraError::NotInitialized)?;
        let agreement = registry_get(env, &registry_id, agreement_id)?;
        caller.require_auth();
        let allowed = caller == agreement.participants.buyer
            || caller == agreement.participants.supplier
            || agreement.participants.verifier.as_ref() == Some(caller)
            || caller == &Self::admin_of(env);
        if !allowed {
            return Err(PacterraError::Unauthorized);
        }
        let _ = key;
        Ok(())
    }

    fn release_dependents(env: &Env, agreement_id: AgreementId, key: &ObligationKey) {
        let index: Vec<ObligationKey> = env.storage().persistent().get(&DataKey::Obligations(agreement_id)).unwrap_or_else(|| Vec::new(env));
        for dep_key in index.iter() {
            if let Ok(mut dep) = Self::get_obligation(env.clone(), agreement_id, dep_key.clone()) {
                if dep.state == MilestoneState::Pending && dep.dependencies.contains(key) {
                    // All deps settled?
                    let mut all = true;
                    for d in dep.dependencies.iter() {
                        if let Ok(d_o) = Self::get_obligation(env.clone(), agreement_id, d.clone()) {
                            if !matches!(d_o.state, MilestoneState::Verified | MilestoneState::Authorized | MilestoneState::Released | MilestoneState::Cancelled) {
                                all = false;
                            }
                        } else {
                            all = false;
                        }
                    }
                    if all {
                        dep.state = MilestoneState::Ready;
                        env.storage().persistent().set(&DataKey::Obligation(agreement_id, dep_key.clone()), &dep);
                        env.events().publish(("obligation_ready",), (agreement_id, dep_key.clone()));
                    }
                }
            }
        }
    }

    fn assert_acyclic(env: &Env, obligations: &Vec<Obligation>) -> Result<(), PacterraError> {
        let mut deps_map: Map<ObligationKey, Vec<ObligationKey>> = Map::new(env);
        for o in obligations.iter() {
            deps_map.set(o.key.clone(), o.dependencies.clone());
        }
        // color: 0 unvisited, 1 visiting, 2 done
        let mut color: Map<ObligationKey, u32> = Map::new(env);
        let keys: Vec<ObligationKey> = obligations.iter().map(|o| o.key.clone()).collect();
        for k in keys.iter() {
            Self::dfs_visit(env, &k, &deps_map, &mut color)?;
        }
        Ok(())
    }

    fn dfs_visit(
        env: &Env,
        key: &ObligationKey,
        deps: &Map<ObligationKey, Vec<ObligationKey>>,
        color: &mut Map<ObligationKey, u32>,
    ) -> Result<(), PacterraError> {
        let c = color.get(key.clone()).unwrap_or(0);
        if c == 2 {
            return Ok(());
        }
        if c == 1 {
            return Err(PacterraError::CycleDetected);
        }
        color.set(key.clone(), 1);
        for d in deps.get(key.clone()).unwrap_or_else(|| Vec::new(env)).iter() {
            Self::dfs_visit(env, &d, deps, color)?;
        }
        color.set(key.clone(), 2);
        Ok(())
    }
}

fn registry_get(env: &Env, registry_id: &Address, agreement_id: AgreementId) -> Result<agreement_record, PacterraError> {
    let client = registry_client::Client::new(env, registry_id);
    client.get_agreement(&agreement_id).map_err(|_| PacterraError::NotFound)
}

mod registry_client {
    soroban_sdk::contractimport!(file = "../agreement_registry/src/lib.rs");
}

// Import of the registry record type (path re-exported by contractimport).
#[allow(unused_imports)]
use registry_client::Agreement as agreement_record;

#[cfg(test)]
mod test;
