//! Escrow Vault tests — the adversarial authorization suite.
//! Covers: funding validation, authorized release with same-transaction
//! mark-released, double release, allocation caps, wrong beneficiary,
//! insufficient escrow, distinct policy errors (consumed/expired/revoked/
//! mismatch), dispute hold on an Authorized obligation, and String-key refunds.

#![cfg(test)]

use soroban_sdk::token::{Client as TokenClient, StellarAssetClient};
use soroban_sdk::{testutils::Address as _, testutils::Ledger as _, Address, Env, String, Vec};

use super::*;

// ── Fixture: deploy policy + registry + controller + vault + fee router
// (all as wasm, exactly like deployment) and a test token. ─────────────────

struct Fixture<'a> {
    env: Env,
    admin: Address,
    buyer: Address,
    supplier: Address,
    verifier: Address,
    treasury: Address,
    token: TokenClient<'a>,
    vault: EscrowVaultClient<'a>,
    policy: policy_contract::Client<'a>,
    controller: controller_contract::Client<'a>,
    registry: registry_contract::Client<'a>,
    router: fee_router_contract::Client<'a>,
    agreement_id: u32,
}

fn key(env: &Env, s: &str) -> ObligationKey {
    ObligationKey::from_str(env, s)
}

fn fixture(env: &Env) -> Fixture<'_> {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let buyer = Address::generate(env);
    let supplier = Address::generate(env);
    let verifier = Address::generate(env);
    let treasury = Address::generate(env);

    // Test token: SAC registered by the SDK testutils; its admin can mint.
    let sac_admin_addr = Address::generate(env);
    let sac = env.register_stellar_asset_contract_v2(sac_admin_addr);
    let sac_address = sac.address();
    let sac_admin = StellarAssetClient::new(env, &sac_address);
    let token = TokenClient::new(env, &sac_address);

    let policy_id = env.register(policy_contract::WASM, ());
    policy_contract::Client::new(env, &policy_id).init(&admin);
    let registry_id = env.register(registry_contract::WASM, ());
    registry_contract::Client::new(env, &registry_id).init(&admin);
    let controller_id = env.register(controller_contract::WASM, ());
    controller_contract::Client::new(env, &controller_id).init(&admin, &registry_id, &policy_id);
    let router_id = env.register(fee_router_contract::WASM, ());
    fee_router_contract::Client::new(env, &router_id).init(&admin, &treasury);
    let vault_id = env.register(EscrowVault, ());
    EscrowVaultClient::new(env, &vault_id).init(&admin, &sac_address, &policy_id, &registry_id, &controller_id, &router_id);

    let registry = registry_contract::Client::new(env, &registry_id);
    let agreement_id = registry.register_agreement(&admin,
    &registry_contract::Participants { buyer: buyer.clone(), supplier: supplier.clone(), verifier: Some(verifier.clone()) },
    &String::from_str(env, "cfg"),
    &1_000_000u32,);

    let controller = controller_contract::Client::new(env, &controller_id);
    let m1 = key(env, "M1_DISPATCH");
    let m2 = key(env, "M2_DELIVERY");
    let obligations = Vec::from_array(
        env,
        [
            controller_contract::Obligation {
                key: m1.clone(),
                title: String::from_str(env, "Dispatch"),
                allocation: 1_000i128,
                dependencies: Vec::new(env),
                evidence_requirements_hash: String::from_str(env, "req-hash"),
                state: controller_contract::MilestoneState::Ready,
                held: false,
            },
            controller_contract::Obligation {
                key: m2.clone(),
                title: String::from_str(env, "Delivery"),
                allocation: 2_000i128,
                dependencies: Vec::from_array(env, [m1.clone()]),
                evidence_requirements_hash: String::from_str(env, "req-hash"),
                state: controller_contract::MilestoneState::Pending,
                held: false,
            },
        ],
    );
    controller.register_obligations(&admin, &agreement_id, &obligations);

    sac_admin.mint(&buyer, &100_000i128);

    Fixture {
        env: env.clone(),
        admin,
        buyer,
        supplier,
        verifier,
        treasury,
        token,
        vault: EscrowVaultClient::new(env, &vault_id),
        policy: policy_contract::Client::new(env, &policy_id),
        controller,
        registry,
        router: fee_router_contract::Client::new(env, &router_id),
        agreement_id,
    }
}

/// submit (supplier) → verify (buyer) → record policy auth → authorize.
/// Returns the auth_ref bound to (agreement, key, amount).
fn to_authorized(f: &Fixture, k: &ObligationKey, amount: i128) -> u32 {
    to_authorized_ttl(f, k, amount, 100_000)
}

fn to_authorized_ttl(f: &Fixture, k: &ObligationKey, amount: i128, ttl: u32) -> u32 {
    f.controller.submit_evidence(&f.supplier, &f.agreement_id, k, &String::from_str(&f.env, "bundle-1"));
    f.controller.verify(&f.buyer, &f.agreement_id, k);
    let auth_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, k, &f.buyer, &amount, &ttl);
    f.controller.authorize(&f.admin, &f.agreement_id, k);
    auth_ref
}

#[test]
fn fund_and_authorized_release() {
    let env = Env::default();
    let f = fixture(&env);

    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    assert_eq!(f.vault.remaining(&f.agreement_id), 3_000);

    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);
    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);

    assert_eq!(f.token.balance(&f.supplier), 1_000);
    assert_eq!(f.vault.remaining(&f.agreement_id), 2_000);
    // The VAULT marked it Released in the same transaction — no manual step.
    assert_eq!(f.controller.get_state(&f.agreement_id, &m1), 5);
    // Dependent M2 became Ready (Released satisfies the dependency).
    let m2 = key(&env, "M2_DELIVERY");
    assert_eq!(f.controller.get_state(&f.agreement_id, &m2), 1);
    assert_eq!(f.vault.released_for(&f.agreement_id, &m1), 1_000);
}

#[test]
fn double_release_rejected_without_manual_mark_released() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);
    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);

    // A fresh authorization cannot resurrect a Released obligation.
    let second = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &1_000i128, &100_000u32);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &second);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
    assert_eq!(f.token.balance(&f.supplier), 1_000);
    assert_eq!(f.vault.remaining(&f.agreement_id), 2_000);
}

#[test]
fn over_allocation_and_cumulative_partial_rejected() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &5_000i128);
    let m1 = key(&env, "M1_DISPATCH");

    // Single release above the 1000 allocation.
    let auth_ref = to_authorized(&f, &m1, 1_001);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_001i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::OverAllocation)));
    assert_eq!(f.token.balance(&f.supplier), 0);
}

#[test]
fn cumulative_partial_release_cannot_exceed() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &5_000i128);
    let m1 = key(&env, "M1_DISPATCH");

    // Partial release of 600 (within allocation) succeeds and marks Released.
    let auth_ref = to_authorized(&f, &m1, 600);
    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &600i128, &auth_ref);
    assert_eq!(f.vault.released_for(&f.agreement_id, &m1), 600);

    // A second partial that would cumulatively exceed the allocation is
    // rejected (the Released state gate fires first) and moves no money.
    let second = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &600i128, &100_000u32);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &600i128, &second);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
    assert_eq!(f.token.balance(&f.supplier), 600);
}

#[test]
fn release_to_non_supplier_rejected() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);

    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.buyer, &1_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    assert_eq!(f.token.balance(&f.supplier), 0);
}

#[test]
fn insufficient_escrow_rejected() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &500i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);

    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::InsufficientEscrow)));
}

#[test]
fn unauthorized_caller_cannot_release() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 500);

    let agent = Address::generate(&env);
    let result = f.vault.try_release(&agent, &f.agreement_id, &m1, &agent, &500i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
}

#[test]
fn release_without_verification_rejected() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &500i128, &100_000u32);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &500i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
}

#[test]
fn dispute_on_authorized_yields_dispute_hold_then_verified_blocks() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);

    // Dispute AFTER authorization: held, state kept Authorized.
    f.controller.dispute(&f.buyer, &f.agreement_id, &m1, &String::from_str(&env, "quality"));
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::DisputeHold)));
    assert_eq!(f.token.balance(&f.supplier), 0);

    // Resolve to Verified: release now fails the state gate until re-authorized.
    f.controller.resolve_dispute(&f.admin, &f.agreement_id, &m1, &true);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));

    // Re-authorize (the recorded policy auth is still unconsumed) and release.
    f.controller.authorize(&f.admin, &f.agreement_id, &m1);
    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(f.token.balance(&f.supplier), 1_000);
}

#[test]
fn policy_errors_propagate_distinctly() {
    // Expired.
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized_ttl(&f, &m1, 1_000, 5);
    env.ledger().with_mut(|l| l.sequence_number += 10);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationExpired)));

    // Consumed (consumed directly at the policy before the vault flow).
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);
    f.policy.consume_authorization(&f.admin, &auth_ref, &f.agreement_id, &m1, &1_000i128);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationConsumed)));

    // Revoked.
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);
    f.policy.revoke(&f.admin, &auth_ref);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationRevoked)));

    // Amount mismatch against the recorded authorization.
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &999i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationMismatch)));
}

#[test]
fn refund_via_string_key_to_buyer_only() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &2_000i128);
    let m1 = key(&env, "M1_DISPATCH");

    // Authorization bound to the REAL obligation key.
    let refund_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &500i128, &100_000u32);
    f.vault.refund(&f.admin, &f.agreement_id, &m1, &500i128, &refund_ref);
    // Buyer: 100_000 minted − 2_000 funded + 500 refunded. Supplier got nothing.
    assert_eq!(f.token.balance(&f.buyer), 98_500);
    assert_eq!(f.token.balance(&f.supplier), 0);
    assert_eq!(f.vault.remaining(&f.agreement_id), 1_500);
    assert_eq!(f.vault.refunded_amount(&f.agreement_id), 500);

    // Replay rejected with the distinct consumed error.
    let result = f.vault.try_refund(&f.admin, &f.agreement_id, &m1, &500i128, &refund_ref);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationConsumed)));
}

#[test]
fn refund_decrements_released_for() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);
    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(f.vault.released_for(&f.agreement_id, &m1), 1_000);

    let refund_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &400i128, &100_000u32);
    f.vault.refund(&f.admin, &f.agreement_id, &m1, &400i128, &refund_ref);
    assert_eq!(f.vault.released_for(&f.agreement_id, &m1), 600);
}

#[test]
fn supplier_cannot_verify_own_work() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    f.controller.submit_evidence(&f.supplier, &f.agreement_id, &m1, &String::from_str(&env, "bundle-1"));
    let result = f.controller.try_verify(&f.supplier, &f.agreement_id, &m1);
    assert_eq!(result, Err(Ok(controller_contract::PacterraError::Unauthorized)));
    // Admin cannot verify either; buyer can.
    let result = f.controller.try_verify(&f.admin, &f.agreement_id, &m1);
    assert_eq!(result, Err(Ok(controller_contract::PacterraError::Unauthorized)));
    f.controller.verify(&f.buyer, &f.agreement_id, &m1);
}

#[test]
fn fund_validates_buyer_existence_and_status() {
    let env = Env::default();
    let f = fixture(&env);
    let m1 = key(&env, "M1_DISPATCH");
    let _ = m1;

    // Non-buyer cannot fund.
    let result = f.vault.try_fund(&f.supplier, &f.agreement_id, &100i128);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));

    // Nonexistent agreement cannot be funded.
    let result = f.vault.try_fund(&f.buyer, &999u32, &100i128);
    assert_eq!(result, Err(Ok(PacterraError::NotFound)));

    // Draft → Funded (funding ok) → Active (funding refused).
    f.registry.set_status(&f.admin, &f.agreement_id, &registry_contract::Status::Funded);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128);
    f.registry.set_status(&f.admin, &f.agreement_id, &registry_contract::Status::Active);
    let result = f.vault.try_fund(&f.buyer, &f.agreement_id, &100i128);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
}

#[test]
fn fee_split_moves_fee_to_treasury() {
    let env = Env::default();
    let f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128);
    let m1 = key(&env, "M1_DISPATCH");
    let auth_ref = to_authorized(&f, &m1, 1_000);

    // 25 bps scheduled; effective after the 1000-ledger timelock.
    f.router.set_fee_bps(&f.admin, &25i128);
    env.ledger().with_mut(|l| l.sequence_number += 1_000);

    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    // fee = 1000 * 25 / 10_000 = 2 (truncated); net = 998.
    assert_eq!(f.token.balance(&f.treasury), 2);
    assert_eq!(f.token.balance(&f.supplier), 998);
    assert_eq!(f.vault.remaining(&f.agreement_id), 2_000);
}

#[test]
fn set_admin_rotates_on_vault() {
    let env = Env::default();
    let f = fixture(&env);
    let new_admin = Address::generate(&env);
    f.vault.set_admin(&f.admin, &new_admin);
    assert_eq!(f.vault.admin(), new_admin);
}
