#![cfg(test)]

use super::*;
use alloc::format;
use soroban_sdk::{testutils::Address as _, Env, String, Vec};

struct Fixture<'a> {
    admin: Address,
    buyer: Address,
    supplier: Address,
    verifier: Address,
    agreement_id: u32,
    controller: ObligationControllerClient<'a>,
    policy: policy_contract::Client<'a>,
}

fn setup(env: &Env) -> Fixture<'_> {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let buyer = Address::generate(env);
    let supplier = Address::generate(env);
    let verifier = Address::generate(env);

    let registry_id = env.register(registry_contract::WASM, ());
    registry_contract::Client::new(env, &registry_id).init(&admin);
    let policy_id = env.register(policy_contract::WASM, ());
    policy_contract::Client::new(env, &policy_id).init(&admin);
    let registry = registry_contract::Client::new(env, &registry_id);
    let agreement_id = registry.register_agreement(&admin,
    &registry_contract::Participants { buyer: buyer.clone(), supplier: supplier.clone(), verifier: Some(verifier.clone()) },
    &String::from_str(env, "cfg"),
    &1_000_000u32,);

    let controller_id = env.register(ObligationController, ());
    ObligationControllerClient::new(env, &controller_id).init(&admin, &registry_id, &policy_id);
    Fixture {
        admin,
        buyer,
        supplier,
        verifier,
        agreement_id,
        controller: ObligationControllerClient::new(env, &controller_id),
        policy: policy_contract::Client::new(env, &policy_id),
    }
}

fn obligation(env: &Env, key: &str, deps: &[&str]) -> Obligation {
    obligation_alloc(env, key, 1_000, deps)
}

fn obligation_alloc(env: &Env, key: &str, allocation: i128, deps: &[&str]) -> Obligation {
    Obligation {
        key: ObligationKey::from_str(env, key),
        title: String::from_str(env, key),
        allocation,
        dependencies: {
            let mut v = Vec::new(env);
            for d in deps { v.push_back(ObligationKey::from_str(env, d)); }
            v
        },
        evidence_requirements_hash: String::from_str(env, "req"),
        state: MilestoneState::Pending,
        held: false,
    }
}

fn k(env: &Env, s: &str) -> ObligationKey {
    ObligationKey::from_str(env, s)
}

/// Drive M1 to Verified as the buyer.
fn to_verified(f: &Fixture, env: &Env, key: &ObligationKey) {
    f.controller.submit_evidence(&f.supplier, &f.agreement_id, key, &String::from_str(env, "b"));
    f.controller.verify(&f.buyer, &f.agreement_id, key);
}

#[test]
fn registration_and_ready_state() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M1_DISPATCH", &[])]);
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);
    assert_eq!(f.controller.get_state(&f.agreement_id, &k(&env, "M1_DISPATCH")), 1); // Ready
}

#[test]
fn unknown_dependency_rejected() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M2_DELIVERY", &["GHOST"])]);
    let result = f.controller.try_register_obligations(&f.admin, &f.agreement_id, &obs);
    assert_eq!(result, Err(Ok(PacterraError::UnknownDependency)));
}

#[test]
fn cycle_rejected() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(
        &env,
        [obligation(&env, "A", &["B"]), obligation(&env, "B", &["A"])],
    );
    let result = f.controller.try_register_obligations(&f.admin, &f.agreement_id, &obs);
    assert_eq!(result, Err(Ok(PacterraError::CycleDetected)));
}

#[test]
fn re_registration_rejected() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M1", &[])]);
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);
    let result = f.controller.try_register_obligations(&f.admin, &f.agreement_id, &obs);
    assert_eq!(result, Err(Ok(PacterraError::AlreadyRegistered)));
}

#[test]
fn duplicate_key_and_invalid_obligations_rejected() {
    let env = Env::default();
    let f = setup(&env);
    let dup = Vec::from_array(&env, [obligation(&env, "M1", &[]), obligation(&env, "M1", &[])]);
    let result = f.controller.try_register_obligations(&f.admin, &f.agreement_id, &dup);
    assert_eq!(result, Err(Ok(PacterraError::DuplicateObligation)));

    let zero_alloc = Vec::from_array(&env, [obligation_alloc(&env, "M1", 0, &[])]);
    let result = f.controller.try_register_obligations(&f.admin, &f.agreement_id, &zero_alloc);
    assert_eq!(result, Err(Ok(PacterraError::InvalidObligation)));

    let empty_key = Vec::from_array(&env, [obligation(&env, "", &[])]);
    let result = f.controller.try_register_obligations(&f.admin, &f.agreement_id, &empty_key);
    assert_eq!(result, Err(Ok(PacterraError::InvalidObligation)));
}

#[test]
fn too_many_obligations_rejected() {
    let env = Env::default();
    let f = setup(&env);
    let mut obs = Vec::new(&env);
    for i in 0..101u32 {
        let key = soroban_sdk::String::from_str(&env, &format!("K{}", i));
        obs.push_back(Obligation {
            key,
            title: String::from_str(&env, "t"),
            allocation: 1,
            dependencies: Vec::new(&env),
            evidence_requirements_hash: String::from_str(&env, "r"),
            state: MilestoneState::Pending,
            held: false,
        });
    }
    let result = f.controller.try_register_obligations(&f.admin, &f.agreement_id, &obs);
    assert_eq!(result, Err(Ok(PacterraError::TooManyObligations)));
}

#[test]
fn dependency_gate_blocks_premature_evidence() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(
        &env,
        [obligation(&env, "M1_DISPATCH", &[]), obligation(&env, "M2_DELIVERY", &["M1_DISPATCH"])],
    );
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);

    // M2 is Pending — evidence submission is refused until M1 is Released.
    let result = f.controller.try_submit_evidence(&f.supplier, &f.agreement_id, &k(&env, "M2_DELIVERY"), &String::from_str(&env, "b"));
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
}

#[test]
fn verified_dependency_does_not_unblock_but_released_does() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(
        &env,
        [obligation(&env, "M1", &[]), obligation(&env, "M2", &["M1"])],
    );
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);
    let m1 = k(&env, "M1");
    let m2 = k(&env, "M2");

    to_verified(&f, &env, &m1);
    // Verified does NOT satisfy the dependency.
    assert_eq!(f.controller.get_state(&f.agreement_id, &m2), 0); // Pending

    // Authorize (with policy authorization) + mark released → M2 Ready.
    f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &1_000i128, &10_000u32);
    f.controller.authorize(&f.admin, &f.agreement_id, &m1);
    f.controller.mark_released(&f.admin, &f.agreement_id, &m1);
    assert_eq!(f.controller.get_state(&f.agreement_id, &m2), 1); // Ready
}

#[test]
fn cancelled_dependency_unblocks_dependent() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(
        &env,
        [obligation(&env, "M1", &[]), obligation(&env, "M2", &["M1"])],
    );
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);
    let m1 = k(&env, "M1");
    let m2 = k(&env, "M2");

    f.controller.dispute(&f.buyer, &f.agreement_id, &m1, &String::from_str(&env, "bad"));
    f.controller.hold(&f.admin, &f.agreement_id, &m1);
    f.controller.resolve_dispute(&f.admin, &f.agreement_id, &m1, &false);
    assert_eq!(f.controller.get_state(&f.agreement_id, &m1), 8); // Cancelled
    assert_eq!(f.controller.get_state(&f.agreement_id, &m2), 1); // Ready
}

#[test]
fn submit_and_verify_roles() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M1", &[])]);
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);
    let key = k(&env, "M1");

    // Buyer cannot submit evidence (supplier/admin only).
    let result = f.controller.try_submit_evidence(&f.buyer, &f.agreement_id, &key, &String::from_str(&env, "b"));
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    f.controller.submit_evidence(&f.supplier, &f.agreement_id, &key, &String::from_str(&env, "b"));

    // Admin cannot verify (buyer/verifier only); supplier cannot either.
    let result = f.controller.try_verify(&f.admin, &f.agreement_id, &key);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let result = f.controller.try_verify(&f.supplier, &f.agreement_id, &key);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    // Verifier can.
    f.controller.verify(&f.verifier, &f.agreement_id, &key);
}

#[test]
fn authorize_requires_policy_authorization() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M1", &[])]);
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);
    let key = k(&env, "M1");
    to_verified(&f, &env, &key);

    let result = f.controller.try_authorize(&f.admin, &f.agreement_id, &key);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationRequired)));

    f.policy.record_authorization(&f.admin, &f.agreement_id, &key, &f.buyer, &1_000i128, &10_000u32);
    f.controller.authorize(&f.admin, &f.agreement_id, &key);
    assert_eq!(f.controller.get_state(&f.agreement_id, &key), 4); // Authorized
}

#[test]
fn dispute_on_authorized_keeps_state_and_sets_hold() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M1", &[])]);
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);
    let key = k(&env, "M1");
    to_verified(&f, &env, &key);
    f.policy.record_authorization(&f.admin, &f.agreement_id, &key, &f.buyer, &1_000i128, &10_000u32);
    f.controller.authorize(&f.admin, &f.agreement_id, &key);

    f.controller.dispute(&f.buyer, &f.agreement_id, &key, &String::from_str(&env, "quality"));
    assert!(f.controller.is_held(&f.agreement_id, &key));
    assert_eq!(f.controller.get_state(&f.agreement_id, &key), 4); // still Authorized

    // Resolve directly to Verified; hold cleared.
    f.controller.resolve_dispute(&f.admin, &f.agreement_id, &key, &true);
    assert!(!f.controller.is_held(&f.agreement_id, &key));
    assert_eq!(f.controller.get_state(&f.agreement_id, &key), 3); // Verified
}

#[test]
fn dispute_hold_and_resolution_via_hold() {
    let env = Env::default();
    let f = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M1", &[])]);
    f.controller.register_obligations(&f.admin, &f.agreement_id, &obs);
    let key = k(&env, "M1");
    to_verified(&f, &env, &key);

    f.controller.dispute(&f.buyer, &f.agreement_id, &key, &String::from_str(&env, "quality"));
    assert!(f.controller.is_held(&f.agreement_id, &key));
    assert_eq!(f.controller.get_state(&f.agreement_id, &key), 6); // Disputed
    f.controller.hold(&f.admin, &f.agreement_id, &key);
    f.controller.resolve_dispute(&f.admin, &f.agreement_id, &key, &true);
    assert!(!f.controller.is_held(&f.agreement_id, &key));
    assert_eq!(f.controller.get_state(&f.agreement_id, &key), 3); // Verified
}

#[test]
fn set_admin_rotates() {
    let env = Env::default();
    let f = setup(&env);
    let new_admin = Address::generate(&env);
    f.controller.set_admin(&f.admin, &new_admin);
    assert_eq!(f.controller.admin(), new_admin);
}
