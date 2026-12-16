#![cfg(test)]

use soroban_sdk::{testutils::Address as _, BytesN, Env, String};

use super::*;

fn setup(env: &Env) -> (Address, Address, EvidenceRegistryClient<'_>) {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let registry_id = env.register(registry_contract::WASM, ());
    let registry = registry_contract::Client::new(env, &registry_id);
    registry.init(&admin);
    let buyer = Address::generate(env);
    let supplier = Address::generate(env);
    registry.register_agreement(&admin,
    &registry_contract::Participants { buyer, supplier, verifier: None },
    &String::from_str(env, "cfg"),
    &1_000_000u32,);
    let id = env.register(EvidenceRegistry, ());
    let client = EvidenceRegistryClient::new(env, &id);
    client.init(&admin, &registry_id);
    (admin, registry_id, client)
}

fn hash(env: &Env, seed: u8) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    bytes[0] = seed;
    BytesN::from_array(env, &bytes)
}

#[test]
fn anchor_and_count() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let issuer = Address::generate(&env);
    let key = String::from_str(&env, "M1_DISPATCH");

    client.anchor(&admin, &1u32, &key, &String::from_str(&env, "bundle-1"), &issuer, &hash(&env, 1));
    client.anchor(&admin, &1u32, &key, &String::from_str(&env, "bundle-1"), &issuer, &hash(&env, 2));
    assert_eq!(client.count(&1u32, &key), 2);
    assert_eq!(client.list(&1u32, &key).len(), 2);
}

#[test]
fn duplicate_hash_rejected() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let issuer = Address::generate(&env);
    let key = String::from_str(&env, "M1");

    client.anchor(&admin, &1u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 9));
    let result = client.try_anchor(&admin, &1u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 9));
    assert_eq!(result, Err(Ok(PacterraError::DuplicateEvidence)));
}

#[test]
fn anchor_on_nonexistent_agreement_rejected() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let issuer = Address::generate(&env);
    let key = String::from_str(&env, "M1");

    let result = client.try_anchor(&admin, &999u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 3));
    assert_eq!(result, Err(Ok(PacterraError::NotFound)));
}

#[test]
fn non_admin_cannot_anchor() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let impostor = Address::generate(&env);
    let key = String::from_str(&env, "M1");
    let issuer = Address::generate(&env);
    let result = client.try_anchor(&impostor, &1u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 3));
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let _ = admin;
}

#[test]
fn revocation_retains_record_and_is_idempotent() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let issuer = Address::generate(&env);
    let key = String::from_str(&env, "M1");

    client.anchor(&admin, &1u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 5));
    client.revoke(&admin, &hash(&env, 5), &String::from_str(&env, "conflicting attestation"));

    // Standard read refuses revoked evidence.
    let result = client.try_get_anchor(&hash(&env, 5));
    assert_eq!(result, Err(Ok(PacterraError::EvidenceRevoked)));
    // Audit read retains it with the reason.
    let raw = client.get_anchor_raw(&hash(&env, 5));
    assert!(raw.revoked);
    assert_eq!(raw.revoke_reason, String::from_str(&env, "conflicting attestation"));

    // Re-revoke succeeds but does not overwrite the first reason.
    client.revoke(&admin, &hash(&env, 5), &String::from_str(&env, "second reason"));
    let raw = client.get_anchor_raw(&hash(&env, 5));
    assert_eq!(raw.revoke_reason, String::from_str(&env, "conflicting attestation"));
}

#[test]
fn set_admin_rotates() {
    let env = Env::default();
    let (admin, _r, client) = setup(&env);
    let new_admin = Address::generate(&env);
    client.set_admin(&admin, &new_admin);
    assert_eq!(client.admin(), new_admin);
}
