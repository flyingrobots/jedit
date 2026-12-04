//! The negative gates of jedit#296 on the authored ReplaceRange path, through
//! Echo's Tick on the pinned candidate stack.
//!
//! Only the exact compiler-produced package, invoked with Jim's input, may
//! change the rope. Each gate offers Echo something else and requires that
//! nothing commits and the store stays the basis:
//!
//! - handwritten packages: altered package bytes, and a canonical
//!   re-encoding with one changed field, are refused at package admission;
//! - caller-authored graph patches: an invocation carrying a patch field is
//!   refused at invocation admission, and input carrying caller effects is
//!   refused by the program;
//! - compatibility fallback: with no package installed, the same invocation
//!   commits nothing, so no native path stands in for the package;
//! - `MutationPlan`, native callbacks and fake transports: the authored-path
//!   sources (this harness and Jim's edit-schedule builder) name none of the
//!   transitional host's planner, a native rule, or a fake transport.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::print_stdout,
    dead_code,
    reason = "a proof harness fails loudly and reports to the terminal; it shares the Tick harness"
)]

include!("support/replace_range_tick_harness.rs");
include!("support/replace_range_tick_proof.rs");

const ROW: &str = "middle-ascii-insert";

/// The exact policy for the compiler-produced package.
fn exact_policy(declared: &Declared) -> EchoOperationAdmissionPolicy {
    EchoOperationAdmissionPolicy::exact(
        declared.identity,
        &declared.coordinate,
        declared.authority,
        declared.budget,
    )
    .with_effect_host_policy(EchoOperationEffectHostPolicyV1::new(
        MAX_RANGE_EDGES,
        make_type_id("jim.replace-range.absent"),
        limits(),
    ))
}

/// Submits raw invocation bytes as an Action, ticks, and returns the
/// outcome; the state must be the basis afterwards.
fn submit_raw(
    proof: &mut Proof,
    case: &Case,
    invocation: Vec<u8>,
) -> Option<EchoOperationActionOutcomeV1> {
    let before = proof.basis();
    let Ok(envelope) = warp_core::echo_operation_action_envelope_v1(
        IngressTarget::ExactHead { key: proof.head },
        invocation,
    ) else {
        // Refused before it can become an Action.
        return None;
    };
    let submission = proof
        .host
        .app()
        .submit_intent(envelope)
        .expect("submitted")
        .submission_id;
    proof.tick("negative");
    assert_eq!(proof.basis().0, before.0, "the state root did not move");
    assert_eq!(
        case.rope_text(&proof.store()),
        case.text("beforeHex"),
        "the rope is the basis"
    );
    proof
        .host
        .echo_operation_action_outcome_v1(&submission)
        .cloned()
}

fn not_committed(outcome: Option<&EchoOperationActionOutcomeV1>) {
    if let Some(EchoOperationActionOutcomeV1::Effect(result)) = outcome {
        assert!(
            !matches!(
                result.arm(),
                warp_core::EchoOperationEffectArmV1::Committed { .. }
            ),
            "nothing commits: {result:?}"
        );
    }
}

#[test]
fn a_package_with_altered_bytes_is_refused_at_admission() {
    let case = case(ROW);
    let proof = open(&case, None, false);
    let mut forged = PACKAGE.to_vec();
    let last = forged.len() - 1;
    forged[last] ^= 0x01;
    let refused = proof
        .host
        .admit_echo_operation_package(&exact_policy(&proof.declared), forged);
    assert!(refused.is_err(), "an altered package is refused");
}

#[test]
fn a_reencoded_package_with_a_changed_field_is_refused_by_the_exact_policy() {
    let case = case(ROW);
    let proof = open(&case, None, false);
    let V::Map(mut fields) = decode(PACKAGE).unwrap() else {
        panic!("package map")
    };
    let ceiling = fields
        .iter_mut()
        .find(|(key, _)| *key == t("budget_ceiling"))
        .map(|(_, value)| value)
        .unwrap();
    let V::Map(limits) = ceiling else {
        panic!("ceiling map")
    };
    let steps = limits
        .iter_mut()
        .find(|(key, _)| *key == t("steps"))
        .unwrap();
    steps.1 = V::Integer((int(&steps.1) - 1).into());
    let forged = encode(&V::Map(fields)).unwrap();
    assert_ne!(forged, PACKAGE, "the forgery differs");
    assert!(decode(&forged).is_ok(), "the forgery is canonical CBOR");
    let refused = proof
        .host
        .admit_echo_operation_package(&exact_policy(&proof.declared), forged);
    assert!(refused.is_err(), "the exact policy refuses another package");
}

#[test]
fn an_invocation_carrying_a_caller_patch_is_refused() {
    let case = case(ROW);
    let mut proof = open(&case, None, true);
    let input = case.input("negative", &case.store(), &case.edit());
    let V::Map(mut fields) = decode(&proof.invocation(&input)).unwrap() else {
        panic!("invocation map")
    };
    let patch = map(vec![("op", t("UpsertNode")), ("node", b([0xab; 32]))]);
    fields.push((t("patch"), V::Array(vec![patch])));
    fields.sort_by_key(|field| encode(&field.0).unwrap());
    let invocation = encode(&V::Map(fields)).unwrap();
    let policy = EchoOperationInvocationAdmissionPolicy::new(
        proof.declared.authority,
        GRANT,
        proof.declared.budget,
    );
    assert!(
        proof
            .host
            .admit_echo_operation_invocation(&policy, &invocation)
            .is_err(),
        "invocation admission refuses a patch field"
    );
    not_committed(submit_raw(&mut proof, &case, invocation).as_ref());
}

#[test]
fn input_carrying_caller_effects_is_refused_by_the_program() {
    let case = case(ROW);
    let mut proof = open(&case, None, true);
    let input = case.input("negative", &case.store(), &case.edit());
    let V::Map(mut fields) = decode(&input).unwrap() else {
        panic!("input map")
    };
    let effect = map(vec![("kind", t("EnsureNode")), ("nodeId", b([0xab; 32]))]);
    fields.push((t("effects"), V::Array(vec![effect])));
    fields.sort_by_key(|field| encode(&field.0).unwrap());
    let forged = encode(&V::Map(fields)).unwrap();
    let invocation = proof.invocation(&forged);
    let outcome = submit_raw(&mut proof, &case, invocation);
    // The envelope accepts the Action; the program itself must refuse it
    // during evaluation, not some earlier stage or no stage at all.
    let Some(EchoOperationActionOutcomeV1::Effect(result)) = &outcome else {
        panic!("the Action is evaluated and refused: {outcome:?}");
    };
    let warp_core::EchoOperationEffectArmV1::EvaluationRefused(refusal) = result.arm() else {
        panic!("the program refuses the input: {:?}", result.arm());
    };
    assert_eq!(
        refusal.stage(),
        warp_core::EchoOperationEffectEvaluationStageV1::Evaluation,
        "refused by the program: {refusal:?}"
    );
    assert!(
        proof.store().node(&NodeId([0xab; 32])).is_none(),
        "the caller's node does not exist"
    );
}

#[test]
fn without_the_package_no_fallback_commits_the_edit() {
    let case = case(ROW);
    let mut proof = open(&case, None, false);
    let input = case.input("negative", &case.store(), &case.edit());
    let invocation = proof.invocation(&input);
    let outcome = submit_raw(&mut proof, &case, invocation);
    not_committed(outcome.as_ref());
}

/// The sources the authored path compiles: the shared harness, proof and
/// boundary helpers, the row runner and
/// Jim's edit-schedule builder.
const AUTHORED_PATH: &[(&str, &str)] = &[
    (
        "tests/support/replace_range_tick_harness.rs",
        include_str!("support/replace_range_tick_harness.rs"),
    ),
    (
        "tests/support/replace_range_tick_proof.rs",
        include_str!("support/replace_range_tick_proof.rs"),
    ),
    (
        "tests/support/replace_range_boundary.rs",
        include_str!("support/replace_range_boundary.rs"),
    ),
    (
        "tests/replace_range_rows.rs",
        include_str!("replace_range_rows.rs"),
    ),
    (
        "tests/replace_range_tick.rs",
        include_str!("replace_range_tick.rs"),
    ),
    (
        "src/rope/edit_schedule.rs",
        include_str!("../src/rope/edit_schedule.rs"),
    ),
    (
        "src/rope/edit_schedule/consumed.rs",
        include_str!("../src/rope/edit_schedule/consumed.rs"),
    ),
];

/// Names of the transitional host's planner, a native rule or callback, and
/// a fake transport. Assembled at run time so this file does not match itself.
fn forbidden() -> Vec<String> {
    [
        ["Mutation", "Plan"].concat(),
        ["rope::", "replace"].concat(),
        ["replace_", "range("].concat(),
        ["plan_", "replace"].concat(),
        ["register_", "rule"].concat(),
        ["Rewrite", "Rule"].concat(),
        ["native_", "rule"].concat(),
        ["Fake", "Transport"].concat(),
        ["fake_", "transport"].concat(),
    ]
    .into()
}

#[test]
fn the_authored_path_names_no_native_planner_callback_or_fake_transport() {
    let mut hits = Vec::new();
    for (file, source) in AUTHORED_PATH {
        for (number, line) in source.lines().enumerate() {
            let code = line.split("//").next().unwrap();
            for name in forbidden() {
                if code.contains(&name) {
                    hits.push(format!("{file}:{} {name}", number + 1));
                }
            }
        }
    }
    assert!(hits.is_empty(), "the authored path names {hits:#?}");
}

#[test]
fn the_edit_schedule_builder_reaches_no_other_rope_module() {
    // In edit_schedule.rs `super` is the transitional rope module; in its
    // submodule `super` is the builder itself.
    let files = [
        (
            include_str!("../src/rope/edit_schedule.rs"),
            &["crate::", "super::"][..],
        ),
        (
            include_str!("../src/rope/edit_schedule/consumed.rs"),
            &["crate::", "super::super"][..],
        ),
    ];
    for (source, outside) in files {
        for line in source.lines().filter(|line| line.starts_with("use ")) {
            assert!(
                !outside.iter().any(|path| line.contains(path)),
                "the builder imports only Echo and its own modules: {line}"
            );
        }
    }
}
