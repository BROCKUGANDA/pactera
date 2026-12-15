#![cfg(test)]

use soroban_sdk::{testutils::Address as _, Env};

use super::*;

fn setup(env: &Env) -> (Address, Address, FeeRouterClient<'_>) {
    let admin = Address::generate(env);
    let treasury = Address::generate(env);
    let id = env.register(FeeRouter, (admin.clone(), treasury.clone()));
    (admin, treasury, FeeRouterClient::new(env, &id))
}

#[test]
fn split_with_fee() {
    let env = Env::default();
    let (admin, treasury, client) = setup(&env);
    client.set_fee_bps(&admin, &25i128).unwrap(); // 0.25%
    let (fee, net) = client.split(&admin, &10_000i128).unwrap();
    assert_eq!(fee, 25);
    assert_eq!(net, 9_975);
    assert_eq!(client.total_fees_collected(), 25);
    assert_eq!(client.treasury().unwrap(), treasury);
}

#[test]
fn fee_cap_enforced() {
    let env = Env::default();
    let (admin, _t, client) = setup(&env);
    let result = client.try_set_fee_bps(&admin, &1_001i128);
    assert_eq!(result, Err(Ok(PacterraError::FeeTooHigh)));
    client.set_fee_bps(&admin, &1_000i128).unwrap(); // exactly 10% allowed
}

#[test]
fn non_admin_cannot_set_fee() {
    let env = Env::default();
    let (admin, _t, client) = setup(&env);
    let impostor = Address::generate(&env);
    let result = client.try_set_fee_bps(&impostor, &25i128);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    let _ = admin;
}

#[test]
fn zero_fee_yields_exact_net() {
    let env = Env::default();
    let (admin, _t, client) = setup(&env);
    let (fee, net) = client.split(&admin, &123_456i128).unwrap();
    assert_eq!(fee, 0);
    assert_eq!(net, 123_456);
}
