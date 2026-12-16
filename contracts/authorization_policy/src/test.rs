#![cfg(test)]

use super::*;
use soroban_sdk::{testutils::Address as _, testutils::Ledger as _, Env, String};

fn setup(env: &Env) -> (Address, AuthorizationPolicyClient<'_>) {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let contract_id = env.register(AuthorizationPolicy, ());
    let client = AuthorizationPolicyClient::new(env, &contract_id);
    client.init(&admin);
    (admin, client)
}

#[test]
fn record_and_read() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M1_DISPATCH");

    let auth_ref = client.record_authorization(&admin, &1u32, &key, &approver, &1_000i128, &100u32);
    let auth = client.get_authorization(&auth_ref);
    assert_eq!(auth.amount, 1_000);
    assert_eq!(auth.agreement_id, 1);
    assert!(!auth.consumed);
    assert!(!auth.revoked);
    assert_eq!(client.list_authorizations(&1u32).len(), 1);
    assert!(client.has_authorization(&1u32, &key));
    assert!(!client.has_authorization(&1u32, &String::from_str(&env, "OTHER")));
    assert!(!client.has_authorization(&9u32, &key));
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

    let auth_ref = client.record_authorization(&admin, &7u32, &key.clone(), &approver, &500i128, &100u32);

    // Wrong amount rejected.
    let result = client.try_consume_authorization(&admin, &auth_ref, &7u32, &key, &400i128);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationMismatch)));
    // Right binding succeeds.
    client.consume_authorization(&admin, &auth_ref, &7u32, &key, &500i128);
    // Replay rejected.
    let result = client.try_consume_authorization(&admin, &auth_ref, &7u32, &key, &500i128);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationConsumed)));
    // Consumed no longer counts for the controller's authorize gate.
    assert!(!client.has_authorization(&7u32, &key));
}

#[test]
fn expiry_enforced_and_reported_distinctly() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M2");

    let auth_ref = client.record_authorization(&admin, &2u32, &key, &approver, &100i128, &5u32);
    env.ledger().with_mut(|l| l.sequence_number += 10);
    assert!(!client.has_authorization(&2u32, &key));
    let result = client.try_consume_authorization(&admin, &auth_ref, &2u32, &key, &100i128);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationExpired)));
}

#[test]
fn revoke_is_distinct_from_consumed() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M3");

    let auth_ref = client.record_authorization(&admin, &3u32, &key, &approver, &250i128, &100u32);
    client.revoke(&admin, &auth_ref);
    let auth = client.get_authorization(&auth_ref);
    assert!(auth.revoked);
    assert!(!auth.consumed);
    assert!(!client.has_authorization(&3u32, &key));
    let result = client.try_consume_authorization(&admin, &auth_ref, &3u32, &key, &250i128);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationRevoked)));
}

#[test]
fn non_admin_cannot_consume() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let approver = Address::generate(&env);
    let key = String::from_str(&env, "M1");
    let agent = Address::generate(&env);

    let auth_ref = client.record_authorization(&admin, &1u32, &key, &approver, &100i128, &100u32);
    let result = client.try_consume_authorization(&agent, &auth_ref, &1u32, &key, &100i128);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let _ = admin;
}


#[test]
fn set_admin_rotates() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let new_admin = Address::generate(&env);
    client.set_admin(&admin, &new_admin);
    assert_eq!(client.admin(), new_admin);
    let result = client.try_set_admin(&admin, &Address::generate(&env));
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
}
