// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>
//! Drives the bounded-read package Jim's package chain compiled from Jim's
//! own source through Echo's public trusted-host entry points, and asserts
//! exactly where Echo stops today.
//!
//! This is an additional product-level witness for Ambyte witness W9. It does
//! not replace Echo's conformance test `w9_typed_read_conformance`
//! (flyingrobots/echo#1056): it has no oracle, no mutation run and no charge.
//!
//! The frontier: the package admits and installs, and the client cannot wrap
//! the ten-field bounded-read invocation in an Action, because Echo's
//! invocation decoder knows no `compiler-produced-bounded-read/v1` kind. This
//! is the same stop as Echo's `w9_frontier_every_case_stops_at_the_action_envelope`.
//! flyingrobots/echo#1074 owns the next step. When it lands this test fails
//! and must be advanced deliberately to the next boundary.
#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

use std::{env, fmt::Write as _, fs};

use echo_edict_canonical::{
    decode_canonical_cbor_v1, encode_canonical_cbor_v1, CanonicalValueV1 as Value,
};
use sha2::{Digest, Sha256};
use warp_core::{
    echo_operation_action_envelope_v1, echo_operation_anchored_node_application_basis_v1,
    echo_operation_package_id_v1, make_head_id, make_node_id, make_type_id, make_warp_id,
    AtomPayload, AttachmentValue, EchoOperationAdmissionErrorKind, EchoOperationAdmissionPolicy,
    EchoOperationArtifactErrorKindV1, EchoOperationBoundedReadCeilingsV1,
    EchoOperationBoundedReadHostPolicyV1, EchoOperationBudgetV1, EchoOperationInvocation,
    EngineBuilder, GraphStore, InboxPolicy, IngressTarget, InstalledEchoOperation, NodeKey,
    NodeRecord, PlaybackMode, SchedulerKind, TrustedRuntimeHost, WorldlineId, WorldlineRuntime,
    WorldlineState, WriterHead, WriterHeadKey,
};

/// Printed when the frontier assertion ran; the package chain requires it.
const MARKER: &str = "JEDIT_BOUNDED_READ_FRONTIER_OK";

/// Echo's retained bounded-read package, `package.sha256` in Echo's
/// `crates/warp-core/tests/fixtures/ambyte-node-atom-read/MANIFEST.json`. The
/// chain already checked the compiled package against it; this repeats the
/// check where the bytes are used.
const ECHO_FIXTURE_SHA256: &str =
    "afd931700018312d6c0d1e249871313d2c21c0ece1ae41d1f17f2be7af9e5284";

/// The package's `operation_coordinate`.
const COORDINATE: &str = "jedit.text.replace_range@1.replaceRange";
/// The package's `target_profile_identity` (Echo provider `echo.dpo@1`,
/// `edict/replace-range/edict.toolchain-lock.json`).
const TARGET_PROFILE: &str = "2e2494121aecf5e6a2d920f5fb85408825d394765fad41484c416397c920fb04";
/// The package's authority profile.
const AUTHORITY_PROFILE: &str = "echo.operation.authority.explicit-read-view/v1";
/// The atom type the program reads.
const DOCUMENT: &str = "document";

/// W9's "five bytes" case (flyingrobots/echo#1056; Echo's W9 harness): the
/// node holds the five-byte `document` atom `alpha`, the input expects it.
const FIVE_BYTES: &[u8] = b"alpha";
/// `M`, the declared maximum of `jedit.text@1.FactBytes` in `edict.lawpack.json`.
const M: u64 = 1_048_576;
/// `U = (5 + M) + 2 + 1` from `ambyte-tariff/2` (lookup 5, one per byte,
/// comparison 2, guard 1); W9 sets the semantic budget `B = U`.
const SEMANTIC_BUDGET: u64 = (5 + M) + 2 + 1;
const _: () = assert!(SEMANTIC_BUDGET == 1_048_584);

/// The public detail Echo gives with the refusal (`echo_operation.rs`,
/// `EchoOperationInvocation::from_canonical_bytes`).
const FRONTIER_DETAIL: &str = "unsupported invocation kind";

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap())
        .collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut text, byte| {
        write!(text, "{byte:02x}").unwrap();
        text
    })
}

/// The package the chain compiled in this build, never a retained copy.
fn compiled_package() -> Vec<u8> {
    let path = env::var("JEDIT_BOUNDED_READ_PACKAGE").expect("the chain names the package");
    let bytes = fs::read(path).expect("compiled package");
    assert_eq!(hex(&Sha256::digest(&bytes)), ECHO_FIXTURE_SHA256);
    bytes
}

/// BLAKE3 over `echo:operation-profile:v1\0`, the label length as 8
/// little-endian bytes, and the label (Echo ruling C006, Table 29 caption).
fn profile_digest(label: &str) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"echo:operation-profile:v1\0");
    hasher.update(&(label.len() as u64).to_le_bytes());
    hasher.update(label.as_bytes());
    *hasher.finalize().as_bytes()
}

/// Admits exactly the package whose bytes are `pinned`.
fn admission_policy(pinned: &[u8]) -> EchoOperationAdmissionPolicy {
    let open =
        EchoOperationBoundedReadCeilingsV1::new(u64::MAX, u64::MAX, u64::MAX, u64::MAX, u64::MAX);
    let target: [u8; 32] = unhex(TARGET_PROFILE).try_into().unwrap();
    EchoOperationAdmissionPolicy::exact(
        echo_operation_package_id_v1(pinned).as_hash(),
        COORDINATE,
        profile_digest(AUTHORITY_PROFILE),
        EchoOperationBudgetV1::new(u64::MAX, u64::MAX, u64::MAX),
    )
    .with_bounded_read_host_policy(
        EchoOperationBoundedReadHostPolicyV1::new([target], open).expect("one target"),
    )
}

/// One worldline whose store holds the `document` atom at `target`.
struct Fixture {
    host: TrustedRuntimeHost,
    head: WriterHeadKey,
    target: NodeKey,
}

fn fixture() -> Fixture {
    let warp_id = make_warp_id("jedit-bounded-read");
    let root = make_node_id("jedit-root");
    let target = NodeKey {
        warp_id,
        local_id: make_node_id("jedit-text"),
    };
    let mut store = GraphStore::new(warp_id);
    store.insert_node(
        root,
        NodeRecord {
            ty: make_type_id("jedit-root"),
        },
    );
    store.insert_node(
        target.local_id,
        NodeRecord {
            ty: make_type_id("node"),
        },
    );
    store.set_node_attachment(
        target.local_id,
        Some(AttachmentValue::Atom(AtomPayload::new(
            make_type_id(DOCUMENT),
            FIVE_BYTES.to_vec().into(),
        ))),
    );
    let worldline_id = WorldlineId::from_bytes([7; 32]);
    let head = WriterHeadKey {
        worldline_id,
        head_id: make_head_id("jedit-head"),
    };
    let mut runtime = WorldlineRuntime::new();
    runtime
        .register_worldline(
            worldline_id,
            WorldlineState::from_root_store(store, root).expect("root state"),
        )
        .expect("worldline");
    runtime
        .register_writer_head(WriterHead::with_routing(
            head,
            PlaybackMode::Play,
            InboxPolicy::AcceptAll,
            None,
            true,
        ))
        .expect("writer head");
    let mut engine_store = GraphStore::default();
    engine_store.insert_node(
        root,
        NodeRecord {
            ty: make_type_id("jedit-engine-root"),
        },
    );
    let engine = EngineBuilder::new(engine_store, root)
        .scheduler(SchedulerKind::Radix)
        .workers(1)
        .build();
    let mut host = TrustedRuntimeHost::new(runtime, engine).expect("host");
    host.enable_in_memory_runtime_wal().expect("in-memory WAL");
    Fixture { host, head, target }
}

fn text(value: &str) -> Value {
    Value::Text(value.to_owned())
}

fn record(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Map(
        fields
            .into_iter()
            .map(|(key, value)| (text(key), value))
            .collect(),
    )
}

fn field(value: &Value, key: &str) -> Value {
    let Value::Map(entries) = value else {
        panic!("expected a map around {key}");
    };
    entries
        .iter()
        .find_map(|(name, value)| (name == &text(key)).then(|| value.clone()))
        .unwrap_or_else(|| panic!("missing field {key}"))
}

/// The ten-field invocation of Echo ruling C006. Echo has no public
/// constructor for the kind yet (flyingrobots/echo#1074), so the client
/// encodes it; `evaluation_basis` and `delegated_budget` come from a public
/// encoding Echo already produces for the same head, as in Echo's W9 harness.
fn invocation_bytes(fixture: &Fixture, installed: &InstalledEchoOperation) -> Vec<u8> {
    let basis = fixture
        .host
        .echo_operation_evaluation_basis_v1(
            fixture.head,
            echo_operation_anchored_node_application_basis_v1(
                fixture.target,
                make_type_id(DOCUMENT),
                FIVE_BYTES,
            ),
        )
        .expect("Echo resolves the current parent basis");
    let carrier = EchoOperationInvocation::anchored_node_attachment_compare_and_set(
        installed.package_id(),
        installed.operation_coordinate(),
        basis,
        profile_digest("jedit-grant"),
        installed.budget_ceiling(),
        fixture.target,
        [0; 32],
        Vec::new(),
    )
    .to_canonical_bytes()
    .expect("public encoding");
    let carrier = decode_canonical_cbor_v1(&carrier).unwrap();
    let address = record([
        ("warpId", Value::Bytes(fixture.target.warp_id.0.to_vec())),
        ("nodeId", Value::Bytes(fixture.target.local_id.0.to_vec())),
        ("typeId", Value::Bytes(make_type_id(DOCUMENT).0.to_vec())),
    ]);
    let input = encode_canonical_cbor_v1(&record([
        ("address", address),
        ("expected", Value::Bytes(FIVE_BYTES.to_vec())),
    ]))
    .unwrap();
    encode_canonical_cbor_v1(&record([
        ("schema", text("echo.operation-invocation/v1")),
        ("kind", text("compiler-produced-bounded-read/v1")),
        (
            "authority_grant_identity",
            Value::Bytes(profile_digest("jedit-grant").to_vec()),
        ),
        ("delegated_budget", field(&carrier, "delegated_budget")),
        ("evaluation_basis", field(&carrier, "evaluation_basis")),
        ("operation_coordinate", text(COORDINATE)),
        (
            "package_id",
            Value::Bytes(installed.package_id().as_hash().to_vec()),
        ),
        ("application_input_bytes", Value::Bytes(input)),
        ("semantic_budget", Value::Integer(SEMANTIC_BUDGET.into())),
        (
            "read_aperture",
            Value::Array(vec![record([
                ("node_id", Value::Bytes(fixture.target.local_id.0.to_vec())),
                ("warp_id", Value::Bytes(fixture.target.warp_id.0.to_vec())),
            ])]),
        ),
    ]))
    .unwrap()
}

#[test]
fn jim_bounded_read_stops_at_the_action_envelope() {
    let package = compiled_package();
    let mut fixture = fixture();
    let admitted = fixture
        .host
        .admit_echo_operation_package(&admission_policy(&package), package)
        .expect("Echo admits the package Jim compiled");
    let installed = fixture
        .host
        .install_admitted_echo_operation_package(admitted)
        .expect("Echo installs the package Jim compiled");
    let invocation = invocation_bytes(&fixture, &installed);
    let refusal = echo_operation_action_envelope_v1(
        IngressTarget::ExactHead { key: fixture.head },
        invocation,
    )
    .expect_err("flyingrobots/echo#1074 landed: advance this test to the next boundary");
    assert_eq!(
        refusal.kind(),
        EchoOperationArtifactErrorKindV1::InvalidStructure
    );
    assert_eq!(refusal.detail(), FRONTIER_DETAIL);
    println!("{MARKER}");
}

#[test]
fn a_package_with_one_byte_changed_is_refused_at_admission() {
    let package = compiled_package();
    let mut changed = package.clone();
    let last = changed.len() - 1;
    changed[last] ^= 1;
    let fixture = fixture();
    // The policy admits exactly the compiled package's identity.
    let refusal = fixture
        .host
        .admit_echo_operation_package(&admission_policy(&package), changed)
        .expect_err("a changed package must not be admitted");
    assert_eq!(
        refusal.kind(),
        EchoOperationAdmissionErrorKind::PackageIdentityMismatch
    );
}
