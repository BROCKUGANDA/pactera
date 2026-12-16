//! Shared types for the PACTERRA contract suite.
//!
//! The suite models the Proof-Carrying Transaction on-chain:
//! agreement identity, obligation state, evidence anchoring and — critically —
//! the financial-authorization gate that separates agent intelligence from
//! settlement authority.

#![no_std]
extern crate alloc;
use soroban_sdk::{contracterror, contracttype, Address, String};

/// Agreement identifier as issued by the platform registry.
pub type AgreementId = u32;

/// Stable obligation key within an agreement (e.g. `M1_DISPATCH`).
pub type ObligationKey = String;

/// Milestone / obligation state machine. Mirrors the platform's formal
/// specification (src/server/state-machines.ts) — transitions are enforced
/// identically on-chain and off-chain.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MilestoneState {
    Pending,
    Ready,
    EvidenceSubmitted,
    Verified,
    Authorized,
    Released,
    Disputed,
    OnHold,
    Cancelled,
}

/// A recorded financial authorization. Single-use, amount-bound, expiry-bound.
/// Money-moving contract functions REQUIRE an unconsumed authorization that
/// matches (agreement, obligation, amount) — this is the wall between agent
/// intelligence and financial authority.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleaseAuthorization {
    pub agreement_id: AgreementId,
    pub obligation_key: ObligationKey,
    pub auth_ref: u32,
    pub approver: Address,
    pub amount: i128,
    /// Ledger number after which this authorization can no longer be consumed.
    pub expiry_ledger: u32,
    pub consumed: bool,
    /// Revoked by the admin (e.g. on dispute) — distinct from `consumed` so a
    /// revoked authorization surfaces `AuthorizationRevoked`, not a replay error.
    pub revoked: bool,
}

/// Participant roles recorded for an agreement.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Participants {
    pub buyer: Address,
    pub supplier: Address,
    /// Optional independent verifier organization.
    pub verifier: Option<Address>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum PacterraError {
    NotInitialized = 1,
    AlreadyInitialized = 2,
    Unauthorized = 3,
    NotFound = 4,
    AlreadyExists = 5,
    InvalidAmount = 6,
    InvalidState = 7,
    CycleDetected = 8,
    UnknownDependency = 9,
    InsufficientEscrow = 10,
    AuthorizationRequired = 11,
    AuthorizationConsumed = 12,
    AuthorizationExpired = 13,
    AuthorizationMismatch = 14,
    DisputeHold = 15,
    AgreementExpired = 16,
    FeeTooHigh = 17,
    Overflow = 18,
    DuplicateEvidence = 19,
    EvidenceRevoked = 20,
    OverAllocation = 21,
    AlreadyRegistered = 22,
    DuplicateObligation = 23,
    InvalidObligation = 24,
    TooManyObligations = 25,
    AuthorizationRevoked = 26,
}

/// Checked i128 addition — money amounts must never overflow silently.
pub fn checked_add(a: i128, b: i128) -> Result<i128, PacterraError> {
    a.checked_add(b).ok_or(PacterraError::Overflow)
}

pub fn checked_sub(a: i128, b: i128) -> Result<i128, PacterraError> {
    a.checked_sub(b).ok_or(PacterraError::Overflow)
}

pub fn checked_mul(a: i128, b: i128) -> Result<i128, PacterraError> {
    a.checked_mul(b).ok_or(PacterraError::Overflow)
}
