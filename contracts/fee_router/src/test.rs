#![cfg(test)]

use soroban_sdk::{testutils::Address as _, testutils::Ledger as _, Env};

use super::*;

fn setup(env: &Env) -> (Address, Address, FeeRouterClient<'_>) {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let treasury = Address::generate(env);
    let id = env.register(FeeRouter, ());
    let client = FeeRouterClient::new(env, &id);
    client.init(&admin, &treasury);
    (admin, treasury, client)
}

#[test]
fn quote_split_with_fee_after_timelock() {
    let env = Env::default();
    let (admin, treasury, client) = setup(&env);
    client.set_fee_bps(&admin, &25i128); // 0.25%, effective +1000
    // Before the timelock the old (zero) rate still applies.
    let (fee, net) = client.quote_split(&10_000i128);
    assert_eq!(fee, 0);
    assert_eq!(net, 10_000);
    assert_eq!(client.fee_bps(), 0);

    env.ledger().with_mut(|l| l.sequence_number += FEE_TIMELOCK_LEDGERS);
    let (fee, net) = client.quote_split(&10_000i128);
    assert_eq!(fee, 25);
    assert_eq!(net, 9_975);
    assert_eq!(client.fee_bps(), 25);
    assert_eq!(client.treasury(), treasury);
}

#[test]
fn quote_split_is_pure() {
    let env = Env::default();
    let (admin, _t, client) = setup(&env);
    client.set_fee_bps(&admin, &100i128);
    env.ledger().with_mut(|l| l.sequence_number += FEE_TIMELOCK_LEDGERS);
    let first = client.quote_split(&50_000i128);
    let second = client.quote_split(&50_000i128);
    assert_eq!(first, second);
    assert_eq!(first, (500, 49_500));
    // Quoting changed nothing observable.
    assert_eq!(client.fee_bps(), 100);
}

#[test]
fn fee_cap_enforced() {
    let env = Env::default();
    let (admin, _t, client) = setup(&env);
    let result = client.try_set_fee_bps(&admin, &1_001i128);
    assert_eq!(result, Err(Ok(PacterraError::FeeTooHigh)));
    client.set_fee_bps(&admin, &1_000i128); // exactly 10% allowed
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
    let (_admin, _t, client) = setup(&env);
    let (fee, net) = client.quote_split(&123_456i128);
    assert_eq!(fee, 0);
    assert_eq!(net, 123_456);
}

#[test]
fn quote_overflow_returns_overflow_not_abort() {
    let env = Env::default();
    let (admin, _t, client) = setup(&env);
    client.set_fee_bps(&admin, &1_000i128);
    env.ledger().with_mut(|l| l.sequence_number += FEE_TIMELOCK_LEDGERS);
    let result = client.try_quote_split(&i128::MAX);
    assert_eq!(result, Err(Ok(PacterraError::Overflow)));
}

#[test]
fn set_admin_rotates() {
    let env = Env::default();
    let (admin, _t, client) = setup(&env);
    let new_admin = Address::generate(&env);
    client.set_admin(&admin, &new_admin);
    assert_eq!(client.admin(), new_admin);
}
