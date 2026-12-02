// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>
//! Jim issues the bounded read it compiled from its own source through Echo's
//! public `TrustedRuntimeHost::tick_once` and observes the result.
//!
//! Ambyte witness W9 includes Jim, the application: the bounded read must
//! occur through Jim as well as through Echo's own conformance test
//! (flyingrobots/echo#1056). This test is that product-level witness. It does
//! not replace Echo's `w9_typed_read_conformance`: it has no oracle, no
//! mutation run and no Echo-internal seam. It uses public entry points only:
//! package admission and installation, the bounded-read grant, the Action
//! envelope, durable submission, `tick_once`, the Action outcome and the public
//! observation accessor.
//!
//! Expected numbers come from the Ambyte specification, Appendix A.1 (Table 15),
//! never from running code: the vectors T1 and T3 name the SHA-256 of the
//! canonical observation, and the charges are those of `ambyte-tariff/2`.
#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

mod support;

use std::fs;

use sha2::{Digest, Sha256};
use support::{
    address, admission_policy, compiled_package, drive, hex, host, observation, submit,
    wal_directory, Reached, Stored, Submitted, C_FAILURE, C_FIVE, FIVE_BYTES, NODE_A,
    NODE_A_ABSENT, U, VECTOR_T1, VECTOR_T3,
};
use warp_core::{
    AmbyteFailureCode, AmbyteOutcome, AmbyteReadDependency, AmbyteValue,
    EchoOperationActionOutcomeV1, EchoOperationBoundedReadArmV1, TrustedRuntimeWalConfig,
};

/// Printed per case; the package chain requires it.
const MARKER: &str = "JEDIT_BOUNDED_READ_TICK_OK";

#[test]
fn jim_five_byte_read_commits_through_tick_once() {
    let dir = wal_directory("five");
    let wal = TrustedRuntimeWalConfig::filesystem(&dir);
    let reached = drive(Stored::Alpha, FIVE_BYTES, &wal);
    let EchoOperationActionOutcomeV1::Committed(receipt) = &reached.outcome else {
        panic!("a five-byte read commits, got {:?}", reached.outcome);
    };
    let commit = receipt.commit_id();
    assert!(
        receipt.commit_global_tick().is_some(),
        "a commit coordinate"
    );

    let observed = observation(&reached.host, &reached.submission);
    assert_eq!(
        observed.outcome(),
        &AmbyteOutcome::Value(AmbyteValue::Bytes(FIVE_BYTES.to_vec())),
        "the value read is alpha"
    );
    assert_eq!(
        observed.reads(),
        [AmbyteReadDependency::Atom(address(NODE_A))].as_slice()
    );
    assert_eq!(observed.charge(), C_FIVE, "C = (5 + 5) + 2 + 1");
    assert!(observed.charge() <= U, "C <= U <= B");
    assert_eq!(
        hex(&observed.digest()),
        VECTOR_T1,
        "specification vector T1"
    );
    assert_eq!(
        hex(&observed.digest()),
        hex(&Sha256::digest(observed.encode())),
        "the digest is SHA-256 of the canonical encoding"
    );

    // A fresh host over the same filesystem WAL finds the same commit and the
    // same observation.
    let Reached {
        host: first,
        submission,
        outcome,
    } = reached;
    drop(first);
    let reopened = host(Stored::Alpha, &wal);
    let recovered = reopened
        .host
        .echo_operation_action_outcome_v1(&submission)
        .cloned();
    assert_eq!(
        recovered.as_ref(),
        Some(&outcome),
        "the same Action outcome"
    );
    let Some(EchoOperationActionOutcomeV1::Committed(again)) = recovered else {
        panic!("the reopened host recovers a commit");
    };
    assert_eq!(again.commit_id(), commit, "the same commit");
    let recovered_observation = observation(&reopened, &submission);
    assert_eq!(recovered_observation, observed, "the same observation");
    assert_eq!(hex(&recovered_observation.digest()), VECTOR_T1);
    assert_eq!(recovered_observation.charge(), C_FIVE);
    let _ = fs::remove_dir_all(&dir);
    println!(
        "{MARKER} five_byte_read observation={} charge={}",
        hex(&observed.digest()),
        observed.charge()
    );
}

#[test]
fn jim_missing_slot_fails_with_charge_five() {
    let dir = wal_directory("missing");
    let wal = TrustedRuntimeWalConfig::filesystem(&dir);
    let reached = drive(Stored::Absent, FIVE_BYTES, &wal);
    let EchoOperationActionOutcomeV1::BoundedRead(result) = &reached.outcome else {
        panic!("a missing slot fails, got {:?}", reached.outcome);
    };
    let EchoOperationBoundedReadArmV1::Failed {
        observation: bytes, ..
    } = result.arm()
    else {
        panic!("a missing slot is Failed, got {:?}", result.arm());
    };
    let observed = observation(&reached.host, &reached.submission);
    assert_eq!(
        hex(bytes),
        hex(&observed.encode()),
        "the Failed record carries the observation bytes"
    );
    let AmbyteOutcome::Failure(occurrence) = observed.outcome() else {
        panic!("a failure, got {:?}", observed.outcome());
    };
    assert_eq!(occurrence.code(), AmbyteFailureCode::Missing);
    assert_eq!(
        observed.reads(),
        [AmbyteReadDependency::AtomAbsent(address(NODE_A_ABSENT))].as_slice()
    );
    assert_eq!(
        observed.charge(),
        C_FAILURE,
        "C = 5, comparison and guard inactive"
    );
    assert_eq!(
        hex(&observed.digest()),
        VECTOR_T3,
        "specification vector T3"
    );
    assert_eq!(
        hex(&Sha256::digest(bytes)),
        VECTOR_T3,
        "SHA-256 of the Failed record's bytes"
    );
    let _ = fs::remove_dir_all(&dir);
    println!(
        "{MARKER} missing_slot observation={} charge={}",
        hex(&observed.digest()),
        observed.charge()
    );
}

#[test]
fn a_package_with_one_byte_changed_is_refused_at_admission() {
    let package = compiled_package();
    let mut changed = package.clone();
    let last = changed.len() - 1;
    changed[last] ^= 1;
    let host = host(Stored::Alpha, &TrustedRuntimeWalConfig::in_memory());
    // The policy admits exactly the compiled package's identity.
    let refusal = host
        .host
        .admit_echo_operation_package(&admission_policy(&package), changed)
        .expect_err("a changed package must not be admitted");
    assert_eq!(
        refusal.kind(),
        warp_core::EchoOperationAdmissionErrorKind::PackageIdentityMismatch
    );
}

#[test]
fn a_budget_one_below_the_compiler_bound_is_refused_with_no_commit() {
    let dir = wal_directory("low");
    let wal = TrustedRuntimeWalConfig::filesystem(&dir);
    let Submitted {
        mut host,
        submission,
    } = submit(Stored::Alpha, FIVE_BYTES, &wal, U - 1);
    host.host.tick_once().unwrap();
    // C005: `U <= B` is checked at public invocation admission, before
    // evaluation. The submission stays pending with a typed obstruction: it
    // has no outcome, no observation and no commit.
    assert!(host
        .host
        .echo_operation_action_outcome_v1(&submission)
        .is_none());
    let obstruction = host
        .host
        .echo_operation_action_admission_obstruction_v1(&submission)
        .expect("a typed admission obstruction");
    assert_eq!(format!("{obstruction:?}"), "SemanticBudgetExceeded");
    assert!(host
        .host
        .echo_operation_bounded_read_observation_v1(&submission)
        .is_none());
    let _ = fs::remove_dir_all(&dir);
}
