//! Agreement Registry tests — happy path, unauthorized caller, forward-only
//! status enforcement, amendments bump versions.

#![cfg(test)]

use super::*;
use pacterra_common::Participants;
use soroban_sdk::{testutils::Address as _, Env, String};

fn setup(env: &Env) -> (Address, Address) {
    let admin = Address::generate(env);
    let contract_id = env.register(AgreementRegistry, (admin.clone(),));
    (admin, contract_id)
}

fn participants(env: &Env) -> Participants {
    Participants {
        buyer: Address::generate(env),
        supplier: Address::generate(env),
        verifier: Some(Address::generate(env)),
    }
}

#[test]
fn register_and_read() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);

    let id = client
        .register_agreement(&admin, &p, &String::from_str(&env, "cfg-hash-v1"))
        .unwrap();
    assert_eq!(id, 1);

    let record = client.get_agreement(&id).unwrap();
    assert_eq!(record.participants.buyer, p.buyer);
    assert_eq!(record.version, 1);
    assert_eq!(client.get_status(&id).unwrap(), Status::Draft);
}

#[test]
fn non_admin_cannot_register() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let impostor = Address::generate(&env);

    let result = client
        .try_register_agreement(&impostor, &participants(&env), &String::from_str(&env, "x"));
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let _ = admin;
}

#[test]
fn status_is_forward_only() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);
    let id = client.register_agreement(&admin, &p, &String::from_str(&env, "cfg")).unwrap();

    client.set_status(&admin, &id, &Status::Active).unwrap();
    // Reverting to Draft is rejected.
    let result = client.try_set_status(&admin, &id, &Status::Draft);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
    // Equal status rejected too.
    let result = client.try_set_status(&admin, &id, &Status::Active);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
    client.set_status(&admin, &id, &Status::Funded).unwrap();
    assert_eq!(client.get_status(&id).unwrap(), Status::Funded);
}

#[test]
fn participant_can_advance_status_but_stranger_cannot() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);
    let id = client.register_agreement(&admin, &p, &String::from_str(&env, "cfg")).unwrap();

    client.set_status(&p.buyer, &id, &Status::Active).unwrap();
    let stranger = Address::generate(&env);
    let result = client.try_set_status(&stranger, &id, &Status::Funded);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
}

#[test]
fn amend_bumps_version() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);
    let id = client.register_agreement(&admin, &p, &String::from_str(&env, "v1")).unwrap();

    let version = client.amend(&admin, &id, &String::from_str(&env, "v2")).unwrap();
    assert_eq!(version, 2);
    assert_eq!(client.get_agreement(&id).unwrap().config_hash, String::from_str(&env, "v2"));
}
