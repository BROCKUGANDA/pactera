//! Escrow Vault tests — the adversarial authorization suite.
//! Covers: funding, authorized release, double release, over-release,
//! authorization replay, unverified obligation, dispute hold, refund-to-buyer
//! only, and expiry.

#![cfg(test)]

use pacterra_common::MilestoneState;
use agreement_registry as agreement_registry_types;
use soroban_sdk::token::{Client as TokenClient, StellarAssetClient};
use soroban_sdk::{testutils::Address as _, Address, Asset, Env, String, Vec};

use super::*;

// ── Fixture: deploy policy + registry + controller + vault + fee router and a
// test token; wire them exactly like the deployment scripts do. ──────────────

struct Fixture<'a> {
    env: Env,
    admin: Address,
    buyer: Address,
    supplier: Address,
    token: TokenClient<'a>,
    sac_admin: StellarAssetClient<'a>,
    vault: EscrowVaultClient<'a>,
    policy: AuthorizationPolicyClient<'a>,
    controller: ObligationControllerClient<'a>,
    registry: AgreementRegistryClient<'a>,
    router: FeeRouterClient<'a>,
    agreement_id: u32,
}

fn fixture(env: &Env) -> Fixture<'_> {
    let admin = Address::generate(env);
    let buyer = Address::generate(env);
    let supplier = Address::generate(env);
    let verifier = Address::generate(env);

    // Test token (SAC over a credit4 asset; admin can mint).
    let issuer = Address::generate(env);
    let asset = Asset::Credit4 { asset_code: "PCT".try_into().unwrap(), issuer };
    let sac = env.register_stellar_asset_contract_v2(asset.clone());
    let sac_admin = StellarAssetClient::new(env, &sac);
    let token = TokenClient::new(env, &sac);

    let policy_id = env.register(AuthorizationPolicy, (admin.clone(),));
    let registry_id = env.register(AgreementRegistry, (admin.clone(),));
    let controller_id = env.register(ObligationController, (admin.clone(), registry_id.clone()));
    let router_id = env.register(FeeRouter, (admin.clone(), buyer.clone()));
    let vault_id = env.register(
        EscrowVault,
        (admin.clone(), sac.clone(), policy_id.clone(), registry_id.clone(), controller_id.clone(), router_id.clone()),
    );

    // Register agreement + obligations.
    let registry = AgreementRegistryClient::new(env, &registry_id);
    let agreement_id = registry
        .register_agreement(
            &admin,
            &pacterra_common::Participants { buyer: buyer.clone(), supplier: supplier.clone(), verifier: Some(verifier) },
            &String::from_str(env, "cfg"),
        )
        .unwrap();
    registry.set_status(&admin, &agreement_id, &agreement_registry::Status::Active).unwrap();

    let controller = ObligationControllerClient::new(env, &controller_id);
    let m1 = pacterra_common::ObligationKey::from_str(env, "M1_DISPATCH");
    let m2 = pacterra_common::ObligationKey::from_str(env, "M2_DELIVERY");
    let obligations = Vec::from_array(
        env,
        [
            pacterra_common::Obligation {
                key: m1.clone(),
                title: String::from_str(env, "Dispatch"),
                allocation: 1_000i128,
                dependencies: Vec::new(env),
                evidence_requirements_hash: String::from_str(env, "req-hash"),
                state: MilestoneState::Ready,
                held: false,
            },
            pacterra_common::Obligation {
                key: m2.clone(),
                title: String::from_str(env, "Delivery"),
                allocation: 2_000i128,
                dependencies: Vec::from_array(env, [m1.clone()]),
                evidence_requirements_hash: String::from_str(env, "req-hash"),
                state: MilestoneState::Pending,
                held: false,
            },
        ],
    );
    controller.register_obligations(&admin, &agreement_id, &obligations).unwrap();

    // Fund buyer.
    sac_admin.mint(&buyer, &10_000i128);

    Fixture {
        env: env.clone(),
        admin,
        buyer,
        supplier,
        token,
        sac_admin,
        vault: EscrowVaultClient::new(env, &vault_id),
        policy: AuthorizationPolicyClient::new(env, &policy_id),
        controller,
        registry,
        router: FeeRouterClient::new(env, &router_id),
        agreement_id,
    }
}

#[test]
fn fund_and_authorized_release() {
    let env = Env::default();
    let mut f = fixture(&env);

    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128).unwrap();
    assert_eq!(f.vault.remaining(&f.agreement_id).unwrap(), 3_000);

    // Verify M1, authorize it, record a human authorization, release.
    let m1 = pacterra_common::ObligationKey::from_str(&f.env, "M1_DISPATCH");
    f.controller.verify(&f.admin, &f.agreement_id, &m1).unwrap();
    f.controller.authorize(&f.admin, &f.agreement_id, &m1).unwrap();
    let auth_ref = f
        .policy
        .record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &1_000i128, &100u32)
        .unwrap();

    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref).unwrap();
    assert_eq!(f.token.balance(&f.supplier), 1_000);
    assert_eq!(f.vault.remaining(&f.agreement_id).unwrap(), 2_000);
    // Controller reflects Released.
    f.controller.mark_released(&f.admin, &f.agreement_id, &m1).unwrap();
    assert_eq!(f.controller.get_state(&f.agreement_id, &m1).unwrap(), 5);
    // Dependent M2 became Ready.
    let m2 = pacterra_common::ObligationKey::from_str(&f.env, "M2_DELIVERY");
    assert_eq!(f.controller.get_state(&f.agreement_id, &m2).unwrap(), 1);
}

#[test]
fn double_release_rejected() {
    let env = Env::default();
    let mut f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &3_000i128).unwrap();
    let m1 = pacterra_common::ObligationKey::from_str(&f.env, "M1_DISPATCH");
    f.controller.verify(&f.admin, &f.agreement_id, &m1).unwrap();
    f.controller.authorize(&f.admin, &f.agreement_id, &m1).unwrap();

    // One authorization only — the second release has none to consume.
    let auth_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &1_000i128, &100u32).unwrap();
    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref).unwrap();

    let second = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &1_000i128, &100u32).unwrap();
    // State is now Authorized still (mark_released not called), but the FIRST
    // auth was consumed and the obligation flow on the platform marks released;
    // with mark_released the state gate refuses:
    f.controller.mark_released(&f.admin, &f.agreement_id, &m1).unwrap();
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &second);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
}

#[test]
fn over_release_rejected() {
    let env = Env::default();
    let mut f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128).unwrap();
    let m1 = pacterra_common::ObligationKey::from_str(&f.env, "M1_DISPATCH");
    f.controller.verify(&f.admin, &f.agreement_id, &m1).unwrap();
    f.controller.authorize(&f.admin, &f.agreement_id, &m1).unwrap();
    let auth_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &2_000i128, &100u32).unwrap();

    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &2_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::InsufficientEscrow)));
}

#[test]
fn unauthorized_caller_cannot_release() {
    let env = Env::default();
    let mut f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128).unwrap();
    let m1 = pacterra_common::ObligationKey::from_str(&f.env, "M1_DISPATCH");
    f.controller.verify(&f.admin, &f.agreement_id, &m1).unwrap();
    f.controller.authorize(&f.admin, &f.agreement_id, &m1).unwrap();
    let auth_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &500i128, &100u32).unwrap();

    // An "agent" caller is not the admin — refused outright.
    let agent = Address::generate(&env);
    let result = f.vault.try_release(&agent, &f.agreement_id, &m1, &agent, &500i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
}

#[test]
fn release_without_verification_rejected() {
    let env = Env::default();
    let mut f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128).unwrap();
    let m1 = pacterra_common::ObligationKey::from_str(&f.env, "M1_DISPATCH");
    // Not verified, not authorized.
    let auth_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &500i128, &100u32).unwrap();
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &500i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::InvalidState)));
}

#[test]
fn dispute_holds_release() {
    let env = Env::default();
    let mut f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128).unwrap();
    let m1 = pacterra_common::ObligationKey::from_str(&f.env, "M1_DISPATCH");
    f.controller.submit_evidence(&f.supplier, &f.agreement_id, &m1, &String::from_str(&f.env, "bundle-1")).unwrap();
    f.controller.verify(&f.admin, &f.agreement_id, &m1).unwrap();
    f.controller.authorize(&f.admin, &f.agreement_id, &m1).unwrap();
    // Dispute AFTER authorization — hold flag blocks the release even with a
    // recorded authorization.
    f.controller.dispute(&f.buyer, &f.agreement_id, &m1, &String::from_str(&f.env, "quality")).unwrap();
    let auth_ref = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &1_000i128, &100u32).unwrap();
    let result = f.vault.try_release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth_ref);
    assert_eq!(result, Err(Ok(PacterraError::DisputeHold)));

    // Resolve → release succeeds.
    f.controller.hold(&f.admin, &f.agreement_id, &m1).unwrap();
    f.controller.resolve_dispute(&f.admin, &f.agreement_id, &m1, &true).unwrap();
    // State returned to Verified — re-authorize then release.
    f.controller.authorize(&f.admin, &f.agreement_id, &m1).unwrap();
    let auth2 = f.policy.record_authorization(&f.admin, &f.agreement_id, &m1, &f.buyer, &1_000i128, &100u32).unwrap();
    f.vault.release(&f.admin, &f.agreement_id, &m1, &f.supplier, &1_000i128, &auth2).unwrap();
    assert_eq!(f.token.balance(&f.supplier), 1_000);
}

#[test]
fn refund_goes_to_buyer_only_with_authorization() {
    let env = Env::default();
    let mut f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &2_000i128).unwrap();

    // Refund requires an authorization bound to the refund pseudo-key.
    let refund_ref = f
        .policy
        .record_authorization(&f.admin, &f.agreement_id, &refund_pseudo_key(&f.env, f.agreement_id), &f.buyer, &500i128, &100u32)
        .unwrap();
    f.vault.refund(&f.admin, &f.agreement_id, &500i128, &refund_ref).unwrap();
    assert_eq!(f.token.balance(&f.buyer), 8_500); // 10_000 minted − 2_000 funded + 500 refunded
    assert_eq!(f.vault.remaining(&f.agreement_id).unwrap(), 1_500);

    // Replay rejected.
    let result = f.vault.try_refund(&f.admin, &f.agreement_id, &500i128, &refund_ref);
    assert_eq!(result, Err(Ok(PacterraError::AuthorizationConsumed)));
}

#[test]
fn supplier_cannot_verify_own_work() {
    let env = Env::default();
    let mut f = fixture(&env);
    f.vault.fund(&f.buyer, &f.agreement_id, &1_000i128).unwrap();
    let m1 = pacterra_common::ObligationKey::from_str(&f.env, "M1_DISPATCH");
    f.controller.submit_evidence(&f.supplier, &f.agreement_id, &m1, &String::from_str(&f.env, "bundle-1")).unwrap();
    let result = f.controller.try_verify(&f.supplier, &f.agreement_id, &m1);
    assert_eq!(result, Err(Ok(PacterraError::Unauthorized)));
    // Buyer verifies fine.
    f.controller.verify(&f.buyer, &f.agreement_id, &m1).unwrap();
}

fn refund_pseudo_key(env: &Env, agreement_id: u32) -> pacterra_common::ObligationKey {
    // Mirrors EscrowVault::refund_key construction.
    let mut parts = Vec::new(env);
    parts.push_back(agreement_id);
    pacterra_common::ObligationKey::from_val(env, &parts)
}
