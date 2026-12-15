#![cfg(test)]

use soroban_sdk::{testutils::Address as _, BytesN, Env, String};

use super::*;

fn setup(env: &Env) -> (Address, EvidenceRegistryClient<'_>) {
    let admin = Address::generate(env);
    let id = env.register(EvidenceRegistry, (admin.clone(),));
    (admin, EvidenceRegistryClient::new(env, &id))
}

fn hash(env: &Env, seed: u8) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    bytes[0] = seed;
    BytesN::from_array(env, &bytes)
}

#[test]
fn anchor_and_count() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let issuer = Address::generate(&env);
    let key = String::from_str(&env, "M1_DISPATCH");

    client.anchor(&admin, &1u32, &key, &String::from_str(&env, "bundle-1"), &issuer, &hash(&env, 1)).unwrap();
    client.anchor(&admin, &1u32, &key, &String::from_str(&env, "bundle-1"), &issuer, &hash(&env, 2)).unwrap();
    assert_eq!(client.count(&1u32, &key), 2);
    assert_eq!(client.list(&1u32, &key).len(), 2);
}

#[test]
fn duplicate_hash_rejected() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let issuer = Address::generate(&env);
    let key = String::from_str(&env, "M1");

    client.anchor(&admin, &1u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 9)).unwrap();
    let result = client.try_anchor(&admin, &1u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 9));
    assert_eq!(result, Err(Ok(PacterraError::DuplicateEvidence)));
}

#[test]
fn non_admin_cannot_anchor() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let impostor = Address::generate(&env);
    let key = String::from_str(&env, "M1");
    let issuer = Address::generate(&env);
    let result = client.try_anchor(&impostor, &1u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 3));
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let _ = admin;
}

#[test]
fn revocation_retains_record() {
    let env = Env::default();
    let (admin, client) = setup(&env);
    let issuer = Address::generate(&env);
    let key = String::from_str(&env, "M1");

    client.anchor(&admin, &1u32, &key, &String::from_str(&env, "b"), &issuer, &hash(&env, 5)).unwrap();
    client.revoke(&admin, &hash(&env, 5), &String::from_str(&env, "conflicting attestation")).unwrap();

    // Standard read refuses revoked evidence.
    let result = client.try_get_anchor(&hash(&env, 5));
    assert_eq!(result, Err(Ok(PacterraError::EvidenceRevoked)));
    // Audit read retains it with the reason.
    let raw = client.get_anchor_raw(&hash(&env, 5)).unwrap();
    assert!(raw.revoked);
    assert_eq!(raw.revoke_reason, String::from_str(&env, "conflicting attestation"));
}
