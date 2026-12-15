#![cfg(test)]

use super::*;
use pacterra_common::{AgreementId, ObligationKey};
use soroban_sdk::{testutils::Address as _, Env, String};

fn setup(env: &Env) -> (Address, AuthorizationPolicyClient<'_>) {
    let admin = Address::generate(env);
    let contract_id = env.register(AuthorizationPolicy, (admin.clone(),));
    (admin, AuthorizationPolicyClient::new(env, &contract_id))
}

#[test]
fn record_and_read() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M1_DISPATCH");

    let auth_ref = client
        .record_authorization(&admin, &1u32, &key, &approver, &1_000i128, &100u32)
        .unwrap();
    let auth = client.get_authorization(&auth_ref).unwrap();
    assert_eq!(auth.amount, 1_000);
    assert_eq!(auth.agreement_id, 1);
    assert!(!auth.consumed);
    assert_eq!(client.list_authorizations(&1u32).len(), 1);
}

#[test]
fn non_admin_cannot_record() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let impostor = Address::generate(&env);
    let key = String::from_str(&env, "M1");
    let approver = Address::generate(&env);

    let result = client.try_record_authorization(&impostor, &1u32, &key, &approver, &100i128, &50u32);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let _ = admin;
}

#[test]
fn consumption_binds_to_agreement_obligation_and_amount() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M1_DISPATCH");

    let auth_ref = client.record_authorization(&admin, &7u32, &key.clone(), &approver, &500i128, &100u32).unwrap();

    // Wrong amount rejected.
    let result = client.try_consume_authorization(&admin, &auth_ref, &7u32, &key, &400i128);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationMismatch)));
    // Right binding succeeds.
    client.consume_authorization(&admin, &auth_ref, &7u32, &key, &500i128).unwrap();
    // Replay rejected.
    let result = client.try_consume_authorization(&admin, &auth_ref, &7u32, &key, &500i128);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationConsumed)));
}

#[test]
fn expiry_enforced() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M2");

    let auth_ref = client.record_authorization(&admin, &2u32, &key, &approver, &100i128, &5u32).unwrap();
    // Advance past expiry.
    env.ledger().with_mut(|l| l.sequence += 10);
    let result = client.try_consume_authorization(&admin, &auth_ref, &2u32, &key, &100i128);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationExpired)));
}

#[test]
fn revoke_blocks_consumption() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M3");

    let auth_ref = client.record_authorization(&admin, &3u32, &key, &approver, &250i128, &100u32).unwrap();
    client.revoke(&admin, &auth_ref).unwrap();
    let result = client.try_consume_authorization(&admin, &auth_ref, &3u32, &key, &250i128);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationConsumed)));
}

#[test]
fn non_admin_cannot_consume() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M1");
    let agent = Address::generate(&env);

    let auth_ref = client.record_authorization(&admin, &1u32, &key, &approver, &100i128, &100u32).unwrap();
    let result = client.try_consume_authorization(&agent, &auth_ref, &1u32, &key, &100i128);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let _ = admin;
}
