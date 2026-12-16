//! Obligation Controller — the on-chain obligation state machine.
//!
//! Tracks milestone allocations, dependency DAGs (cycle-rejecting), evidence
//! requirements hashes and state transitions that mirror the platform's formal
//! specification:
//!   Pending → Ready            (all dependencies Released or Cancelled)
//!   Ready → EvidenceSubmitted  (supplier or admin records a bundle)
//!   EvidenceSubmitted → Verified (buyer or verifier only)
//!   Verified → Authorized      (admin, with a recorded policy authorization)
//!   any non-terminal → Disputed; dispute on Authorized keeps the state and
//!   sets the hold flag so the vault refuses with `DisputeHold`
//!
//! `is_held` is consulted by the escrow vault before every release/refund.

#![no_std]
extern crate alloc;
use pacterra_common::{AgreementId, MilestoneState, ObligationKey, PacterraError};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, IntoVal, Map, String, TryFromVal, Val, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    RegistryId,
    PolicyId,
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

/// Maximum obligations per agreement (bounds registration/storage cost).
pub const MAX_OBLIGATIONS: u32 = 100;

fn touch(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, 100_000, 500_000);
}

#[contract]
pub struct ObligationController;

#[contractimpl]
impl ObligationController {
    pub fn init(env: Env, admin: Address, registry_id: Address, policy_id: Address) -> Result<(), PacterraError> {
        if env.storage().persistent().has(&DataKey::Admin) {
            return Err(PacterraError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().persistent().set(&DataKey::Admin, &admin);
        touch(&env, &DataKey::Admin);
        env.storage().persistent().set(&DataKey::RegistryId, &registry_id);
        touch(&env, &DataKey::RegistryId);
        env.storage().persistent().set(&DataKey::PolicyId, &policy_id);
        touch(&env, &DataKey::PolicyId);
        env.events().publish(("initialized",), (admin, registry_id, policy_id));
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

    /// Register the obligation set for an agreement. Admin-only; the whole set
    /// is registered atomically so dependencies always resolve locally.
    /// One set per agreement — re-registration is rejected rather than
    /// silently overwriting live milestone state.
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
        if env.storage().persistent().has(&DataKey::Obligations(agreement_id)) {
            return Err(PacterraError::AlreadyRegistered);
        }
        if obligations.len() == 0 {
            return Err(PacterraError::InvalidObligation);
        }
        if obligations.len() > MAX_OBLIGATIONS {
            return Err(PacterraError::TooManyObligations);
        }
        // Per-obligation validity + duplicate keys.
        let mut seen: Vec<ObligationKey> = Vec::new(&env);
        for o in obligations.iter() {
            if o.key.len() == 0 || o.title.len() == 0 || o.allocation <= 0 {
                return Err(PacterraError::InvalidObligation);
            }
            if seen.contains(&o.key) {
                return Err(PacterraError::DuplicateObligation);
            }
            seen.push_back(o.key.clone());
        }

        // Dependency integrity: every dependency must exist in this set.
        let keys = seen.clone();
        for o in obligations.iter() {
            for dep in o.dependencies.iter() {
                if !keys.contains(&dep) {
                    return Err(PacterraError::UnknownDependency);
                }
            }
        }
        // Cycle rejection: iterative DFS with visiting/done coloring.
        Self::assert_acyclic(&env, &obligations)?;

        let mut index: Vec<ObligationKey> = Vec::new(&env);
        for o in obligations.iter() {
            let mut rec = o.clone();
            rec.state = if o.dependencies.len() == 0 { MilestoneState::Ready } else { MilestoneState::Pending };
            rec.held = false;
            let dk = DataKey::Obligation(agreement_id, o.key.clone());
            env.storage().persistent().set(&dk, &rec);
            touch(&env, &dk);
            index.push_back(o.key.clone());
        }
        env.storage().persistent().set(&DataKey::Obligations(agreement_id), &index);
        touch(&env, &DataKey::Obligations(agreement_id));
        env.events().publish(("obligations_registered",), (agreement_id, index.len()));
        Ok(())
    }

    /// Advance Ready → EvidenceSubmitted. Supplier or admin only — the buyer
    /// (who verifies) and the verifier never submit their own evidence here.
    pub fn submit_evidence(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey, bundle_ref: String) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        let agreement = agreement_of(&env, agreement_id)?;
        caller.require_auth();
        if caller != agreement.participants.supplier && caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::Ready {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::EvidenceSubmitted;
        let dk = DataKey::Obligation(agreement_id, key.clone());
        env.storage().persistent().set(&dk, &o);
        touch(&env, &dk);
        env.events().publish(("evidence_submitted",), (agreement_id, key, bundle_ref));
        Ok(())
    }

    /// Advance EvidenceSubmitted → Verified. Buyer or verifier ONLY — a
    /// supplier can never verify its own work, and the platform admin is not
    /// a verifier substitute.
    pub fn verify(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey) -> Result<(), PacterraError> {
        let agreement = agreement_of(&env, agreement_id)?;
        caller.require_auth();
        let allowed = caller == agreement.participants.buyer
            || agreement.participants.verifier.as_ref() == Some(&caller);
        if !allowed {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::EvidenceSubmitted {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::Verified;
        let dk = DataKey::Obligation(agreement_id, key.clone());
        env.storage().persistent().set(&dk, &o);
        touch(&env, &dk);
        Self::release_dependents(&env, agreement_id, &key, false);
        env.events().publish(("obligation_verified",), (agreement_id, key));
        Ok(())
    }

    /// Mark Authorized. Admin-only, from Verified, and only with a recorded,
    /// unconsumed, unexpired policy authorization for this obligation.
    pub fn authorize(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let policy_id: Address = env.storage().persistent().get(&DataKey::PolicyId).ok_or(PacterraError::NotInitialized)?;
        let client = policy_contract::Client::new(&env, &policy_id);
        match client.try_has_authorization(&agreement_id, &key) {
            Ok(Ok(true)) => {}
            Ok(Ok(false)) | Ok(Err(_)) | Err(Err(_)) => return Err(PacterraError::AuthorizationRequired),
            Err(Ok(e)) => return Err(contract_err(&env, e, PacterraError::AuthorizationRequired)),
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if o.state != MilestoneState::Verified {
            return Err(PacterraError::InvalidState);
        }
        o.state = MilestoneState::Authorized;
        let dk = DataKey::Obligation(agreement_id, key.clone());
        env.storage().persistent().set(&dk, &o);
        touch(&env, &dk);
        env.events().publish(("obligation_authorized",), (agreement_id, key));
        Ok(())
    }

    /// Mark Released (the vault calls this in the same transaction as the
    /// token transfers, before them — atomicity makes a failed transfer
    /// revert the state change too).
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
        let dk = DataKey::Obligation(agreement_id, key.clone());
        env.storage().persistent().set(&dk, &o);
        touch(&env, &dk);
        Self::release_dependents(&env, agreement_id, &key, false);
        env.events().publish(("obligation_released",), (agreement_id, key));
        Ok(())
    }

    /// Open a dispute. On an Authorized obligation the state is KEPT (so the
    /// vault's hold check, consulted before the state gate, can surface
    /// `DisputeHold`); otherwise the obligation moves to Disputed.
    pub fn dispute(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey, reason: String) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        let agreement = agreement_of(&env, agreement_id)?;
        caller.require_auth();
        let allowed = caller == agreement.participants.buyer
            || caller == agreement.participants.supplier
            || agreement.participants.verifier.as_ref() == Some(&caller)
            || caller == admin;
        if !allowed {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        if matches!(o.state, MilestoneState::Released | MilestoneState::Cancelled) {
            return Err(PacterraError::InvalidState);
        }
        if o.state != MilestoneState::Authorized {
            o.state = MilestoneState::Disputed;
        }
        o.held = true;
        let dk = DataKey::Obligation(agreement_id, key.clone());
        env.storage().persistent().set(&dk, &o);
        touch(&env, &dk);
        env.events().publish(("obligation_disputed",), (agreement_id, key, reason));
        Ok(())
    }

    /// Under independent review (Disputed only; an Authorized-held obligation
    /// resolves directly).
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
        let dk = DataKey::Obligation(agreement_id, key.clone());
        env.storage().persistent().set(&dk, &o);
        touch(&env, &dk);
        env.events().publish(("obligation_hold",), (agreement_id, key));
        Ok(())
    }

    /// Resolve a dispute (admin). Always clears the hold.
    /// `to_verified=true` → Verified (re-authorization required before any
    /// release); `false` → Cancelled, and dependents unblock (a cancelled
    /// dependency is terminal-satisfied).
    pub fn resolve_dispute(env: Env, caller: Address, agreement_id: AgreementId, key: ObligationKey, to_verified: bool) -> Result<(), PacterraError> {
        let admin: Address = env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)?;
        caller.require_auth();
        if caller != admin {
            return Err(PacterraError::Unauthorized);
        }
        let mut o = Self::get_obligation(env.clone(), agreement_id, key.clone())?;
        let resolvable = matches!(o.state, MilestoneState::Disputed | MilestoneState::OnHold)
            || (o.state == MilestoneState::Authorized && o.held);
        if !resolvable {
            return Err(PacterraError::InvalidState);
        }
        o.state = if to_verified { MilestoneState::Verified } else { MilestoneState::Cancelled };
        o.held = false;
        let dk = DataKey::Obligation(agreement_id, key.clone());
        env.storage().persistent().set(&dk, &o);
        touch(&env, &dk);
        if !to_verified {
            Self::release_dependents(&env, agreement_id, &key, true);
        }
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

    pub fn admin(env: Env) -> Result<Address, PacterraError> {
        env.storage().persistent().get(&DataKey::Admin).ok_or(PacterraError::NotInitialized)
    }

    // ── internal ──────────────────────────────────────────────────────────

    /// Advance Pending dependents whose dependencies are all terminal
    /// (Released or Cancelled). Verified/Authorized do NOT satisfy.
    fn release_dependents(env: &Env, agreement_id: AgreementId, key: &ObligationKey, by_cancellation: bool) {
        let index: Vec<ObligationKey> = env.storage().persistent().get(&DataKey::Obligations(agreement_id)).unwrap_or_else(|| Vec::new(env));
        touch(env, &DataKey::Obligations(agreement_id));
        for dep_key in index.iter() {
            if let Ok(mut dep) = Self::get_obligation(env.clone(), agreement_id, dep_key.clone()) {
                if dep.state == MilestoneState::Pending && dep.dependencies.contains(key) {
                    let mut all = true;
                    for d in dep.dependencies.iter() {
                        if let Ok(d_o) = Self::get_obligation(env.clone(), agreement_id, d.clone()) {
                            if !matches!(d_o.state, MilestoneState::Released | MilestoneState::Cancelled) {
                                all = false;
                                break;
                            }
                        } else {
                            all = false;
                            break;
                        }
                    }
                    if all {
                        dep.state = MilestoneState::Ready;
                        let dk = DataKey::Obligation(agreement_id, dep_key.clone());
                        env.storage().persistent().set(&dk, &dep);
                        touch(env, &dk);
                        if by_cancellation {
                            env.events().publish(("obligation_unblocked_by_cancellation",), (agreement_id, dep_key.clone(), key.clone()));
                        } else {
                            env.events().publish(("obligation_ready",), (agreement_id, dep_key.clone()));
                        }
                    }
                }
            }
        }
    }

    /// Iterative DFS cycle check (explicit stack — no recursion-depth DoS).
    /// color: absent = unvisited, 1 = visiting (on stack), 2 = done.
    fn assert_acyclic(env: &Env, obligations: &Vec<Obligation>) -> Result<(), PacterraError> {
        let mut deps_map: Map<ObligationKey, Vec<ObligationKey>> = Map::new(env);
        for o in obligations.iter() {
            deps_map.set(o.key.clone(), o.dependencies.clone());
        }
        let mut color: Map<ObligationKey, u32> = Map::new(env);
        for start in obligations.iter() {
            let start_key = start.key.clone();
            if color.get(start_key.clone()).unwrap_or(0) == 2 {
                continue;
            }
            // Stack of (key, next dependency index).
            let mut stack: Vec<(ObligationKey, u32)> = Vec::new(env);
            color.set(start_key.clone(), 1);
            stack.push_back((start_key, 0));
            while !stack.is_empty() {
                let top_idx = stack.len() - 1;
                let (k, i) = stack.get(top_idx).unwrap();
                let deps = deps_map.get(k.clone()).unwrap_or_else(|| Vec::new(env));
                if i < deps.len() {
                    // Advance the iterator position on the stack top.
                    stack.set(top_idx, (k.clone(), i + 1));
                    let d = deps.get(i).unwrap();
                    match color.get(d.clone()).unwrap_or(0) {
                        1 => return Err(PacterraError::CycleDetected),
                        2 => {}
                        _ => {
                            color.set(d.clone(), 1);
                            stack.push_back((d, 0));
                        }
                    }
                } else {
                    color.set(k.clone(), 2);
                    stack.pop_back();
                }
            }
        }
        Ok(())
    }
}

/// Convert an imported contract's typed error (a Soroban error code) back to
/// the shared `PacterraError`, falling back when the code is not one of ours.
fn contract_err<E: Into<soroban_sdk::Error>>(env: &Env, e: E, fallback: PacterraError) -> PacterraError {
    let err: soroban_sdk::Error = e.into();
    let v: Val = err.into_val(env);
    PacterraError::try_from_val(env, &v).unwrap_or(fallback)
}

fn agreement_of(env: &Env, agreement_id: AgreementId) -> Result<registry_contract::Agreement, PacterraError> {
    let registry_id: Address = env.storage().persistent().get(&DataKey::RegistryId).ok_or(PacterraError::NotInitialized)?;
    let client = registry_contract::Client::new(env, &registry_id);
    match client.try_get_agreement(&agreement_id) {
        Ok(Ok(agreement)) => Ok(agreement),
        Ok(Err(_)) => Err(PacterraError::NotFound),
        Err(Ok(e)) => Err(contract_err(env, e, PacterraError::NotFound)),
        Err(Err(_)) => Err(PacterraError::NotFound),
    }
}

mod registry_contract {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pacterra_agreement_registry.wasm");
}

mod policy_contract {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pacterra_authorization_policy.wasm");
}

#[cfg(test)]
mod test;
