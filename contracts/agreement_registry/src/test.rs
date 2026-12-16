//! Agreement Registry tests — happy path, unauthorized caller, the lifecycle
//! transition matrix, expiry gating, amend restrictions, admin rotation.

#![cfg(test)]

use super::*;
use pacterra_common::Participants;
use soroban_sdk::{testutils::Address as _, testutils::Ledger as _, Env, String};

const EXPIRY: u32 = 10_000;

fn setup(env: &Env) -> (Address, Address) {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let contract_id = env.register(AgreementRegistry, ());
    AgreementRegistryClient::new(env, &contract_id).init(&admin);
    (admin, contract_id)
}

fn participants(env: &Env) -> Participants {
    Participants {
        buyer: Address::generate(env),
        supplier: Address::generate(env),
        verifier: Some(Address::generate(env)),
    }
}

fn register(env: &Env, client: &AgreementRegistryClient, admin: &Address, p: &Participants) -> AgreementId {
    client.register_agreement(admin, p, &String::from_str(env, "cfg"), &EXPIRY)
}

#[test]
fn register_and_read() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);

    let id = register(&env, &client, &admin, &p);
    assert_eq!(id, 1);

    let record = client.get_agreement(&id);
    assert_eq!(record.participants.buyer, p.buyer);
    assert_eq!(record.version, 1);
    assert_eq!(record.expiry_ledger, EXPIRY);
    assert_eq!(client.get_status(&id), Status::Draft);
}

#[test]
fn non_admin_cannot_register() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let impostor = Address::generate(&env);

    let result = client.try_register_agreement(&impostor, &participants(&env), &String::from_str(&env, "x"), &EXPIRY);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let _ = admin;
}

#[test]
fn status_matrix_enforced() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);
    let id = register(&env, &client, &admin, &p);

    // Draft → Active is not in the matrix.
    let result = client.try_set_status(&admin, &id, &Status::Active);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
    // Draft → Funded → Active is.
    client.set_status(&admin, &id, &Status::Funded);
    client.set_status(&admin, &id, &Status::Active);
    // Backwards rejected.
    let result = client.try_set_status(&admin, &id, &Status::Funded);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
    // Terminal: nothing leaves Completed.
    client.set_status(&admin, &id, &Status::Completed);
    let result = client.try_set_status(&admin, &id, &Status::Cancelled);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
}

#[test]
fn participant_cannot_jump_draft_to_completed() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);
    let id = register(&env, &client, &admin, &p);

    let result = client.try_set_status(&p.buyer, &id, &Status::Completed);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));

    // Participant may cancel from Draft; stranger may not.
    let stranger = Address::generate(&env);
    let result = client.try_set_status(&stranger, &id, &Status::Cancelled);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    client.set_status(&p.supplier, &id, &Status::Cancelled);
    assert_eq!(client.get_status(&id), Status::Cancelled);
}

#[test]
fn completed_and_expired_are_admin_only_and_expired_needs_expiry() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);
    let id = register(&env, &client, &admin, &p);
    client.set_status(&admin, &id, &Status::Funded);
    client.set_status(&admin, &id, &Status::Active);

    // Participant cannot complete; admin can.
    let result = client.try_set_status(&p.buyer, &id, &Status::Completed);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));

    // Expired before expiry_ledger rejected even for admin.
    let result = client.try_set_status(&admin, &id, &Status::Expired);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
    env.ledger().with_mut(|l| l.sequence_number = EXPIRY);
    client.set_status(&admin, &id, &Status::Expired);
    assert_eq!(client.get_status(&id), Status::Expired);
}

#[test]
fn amend_bumps_version_and_is_locked_after_draft_or_active() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let p = participants(&env);
    let id = register(&env, &client, &admin, &p);

    let version = client.amend(&admin, &id, &String::from_str(&env, "v2"));
    assert_eq!(version, 2);
    assert_eq!(client.get_agreement(&id).config_hash, String::from_str(&env, "v2"));

    client.set_status(&admin, &id, &Status::Funded);
    client.set_status(&admin, &id, &Status::Active);
    client.set_status(&admin, &id, &Status::Completed);
    let result = client.try_amend(&admin, &id, &String::from_str(&env, "v3"));
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
}

#[test]
fn set_admin_rotates() {
    let env = Env::default();
    let (admin, contract_id) = setup(&env);
    let client = AgreementRegistryClient::new(&env, &contract_id);
    let new_admin = Address::generate(&env);

    let impostor = Address::generate(&env);
    let result = client.try_set_admin(&impostor, &new_admin);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));

    client.set_admin(&admin, &new_admin);
    assert_eq!(client.admin(), new_admin);
}
