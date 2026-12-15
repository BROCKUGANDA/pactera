#![cfg(test)]

use pacterra_common::{MilestoneState, Obligation};
use soroban_sdk::{testutils::Address as _, Env, String, Vec};

use super::*;

fn setup(env: &Env) -> (Address, Address, ObligationControllerClient<'_>) {
    let admin = Address::generate(env);
    let registry_id = Address::generate(env); // stubbed for role checks in unit tests
    let id = env.register(ObligationController, (admin.clone(), registry_id));
    (admin, registry_id, ObligationControllerClient::new(env, &id))
}

fn obligation(env: &Env, key: &str, deps: &[&str]) -> Obligation {
    Obligation {
        key: ObligationKey::from_str(env, key),
        title: String::from_str(env, key),
        allocation: 1_000,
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

#[test]
fn registration_and_ready_state() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M1_DISPATCH", &[])]);
    client.register_obligations(&admin, &1u32, &obs).unwrap();
    assert_eq!(client.get_state(&1u32, &ObligationKey::from_str(&env, "M1_DISPATCH")).unwrap(), 1); // Ready
}

#[test]
fn unknown_dependency_rejected() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M2_DELIVERY", &["GHOST"])]);
    let result = client.try_register_obligations(&admin, &1u32, &obs);
    assert_eq!(result, Err(Ok(PacterraError::UnknownDependency)));
}

#[test]
fn cycle_rejected() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let obs = Vec::from_array(
        &env,
        [obligation(&env, "A", &["B"]), obligation(&env, "B", &["A"])],
    );
    let result = client.try_register_obligations(&admin, &1u32, &obs);
    assert_eq!(result, Err(Ok(PacterraError::CycleDetected)));
}

#[test]
fn dependency_gate_blocks_premature_evidence() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let m1 = obligation(&env, "M1_DISPATCH", &[]);
    let m2 = obligation(&env, "M2_DELIVERY", &["M1_DISPATCH"]);
    let obs = Vec::from_array(&env, [m1, m2]);
    client.register_obligations(&admin, &1u32, &obs).unwrap();

    // M2 is Pending — evidence submission is refused until M1 verifies.
    let m2key = ObligationKey::from_str(&env, "M2_DELIVERY");
    let result = client.try_submit_evidence(&admin, &1u32, &m2key, &String::from_str(&env, "b"));
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
}

#[test]
fn dispute_dispute_hold_and_resolution() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let obs = Vec::from_array(&env, [obligation(&env, "M1_DISPATCH", &[])]);
    client.register_obligations(&admin, &1u32, &obs).unwrap();
    let key = ObligationKey::from_str(&env, "M1_DISPATCH");

    client.submit_evidence(&admin, &1u32, &key, &String::from_str(&env, "b")).unwrap();
    client.verify(&admin, &1u32, &key).unwrap();
    client.dispute(&admin, &1u32, &key, &String::from_str(&env, "quality")).unwrap();
    assert!(client.is_held(&1u32, &key).unwrap());
    client.hold(&admin, &1u32, &key).unwrap();
    client.resolve_dispute(&admin, &1u32, &key, &true).unwrap();
    assert!(!client.is_held(&1u32, &key).unwrap());
    assert_eq!(client.get_state(&1u32, &key).unwrap(), 3); // Verified
}
