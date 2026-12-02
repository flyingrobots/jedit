// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>
//! The fixture and the public-entry-point driver of the tick test: one
//! worldline, the compiled package, a grant, the invocation, the tick. See
//! `../tick.rs`.
#![allow(dead_code, clippy::expect_used, clippy::panic, clippy::unwrap_used)]

use std::{env, fmt::Write as _, fs, path::Path, sync::atomic::AtomicU64, sync::atomic::Ordering};

use echo_edict_canonical::{
    decode_canonical_cbor_v1, encode_canonical_cbor_v1, CanonicalValueV1 as Value,
};
use sha2::{Digest, Sha256};
use warp_core::{
    echo_operation_action_envelope_v1, echo_operation_package_id_v1, make_head_id, make_node_id,
    make_type_id, AtomPayload, AttachmentValue, EchoBoundedReadAuthorizationV1,
    EchoBoundedReadCapabilityV1, EchoBoundedReadGrantV1, EchoBoundedReadObservationLookupV1,
    EchoOperationActionOutcomeV1, EchoOperationAdmissionPolicy, EchoOperationApplicationBasisV1,
    EchoOperationBoundedReadCeilingsV1, EchoOperationBoundedReadHostPolicyV1,
    EchoOperationBudgetV1, EchoOperationInvocation, EchoOperationInvocationAdmissionPolicy,
    EngineBuilder, GraphStore, InboxPolicy, IngressTarget, InstalledEchoOperation, NodeId, NodeKey,
    NodeRecord, PlaybackMode, SchedulerKind, TrustedRuntimeHost, TrustedRuntimeWalConfig, TypeId,
    WarpId, WorldlineId, WorldlineRuntime, WorldlineState, WriterHead, WriterHeadKey,
};

/// The package's `operation_coordinate`.
pub const COORDINATE: &str = "jedit.text.replace_range@1.replaceRange";
/// The package's `target_profile_identity` (Echo provider `echo.dpo@1`).
pub const TARGET_PROFILE: &str = "2e2494121aecf5e6a2d920f5fb85408825d394765fad41484c416397c920fb04";
/// The package's authority profile.
pub const AUTHORITY_PROFILE: &str = "echo.operation.authority.explicit-read-view/v1";
/// The tariff of the package's `semantic_bound` and of the invocation's budget.
pub const TARIFF: &str = "ambyte-tariff/2";

/// `SHA-256` of the package Echo retains as `ambyte-node-atom-read`
/// (`MANIFEST.json`, `package.sha256`); the chain checked the compiled package
/// against it, and this repeats the check where the bytes are used.
pub const ECHO_FIXTURE_SHA256: &str =
    "a38f1b6694a577d71ce7ff89903a8a014fd8670ab2367bc1f75b93a4d72c0e84";

/// Read lookup fee, per-byte price, comparison and guard of `ambyte-tariff/2`.
pub const READ_LOOKUP: u64 = 5;
pub const READ_PER_BYTE: u64 = 1;
pub const COMPARISON: u64 = 2;
pub const GUARD: u64 = 1;
/// `M`, the declared maximum of `jedit.text@1.FactBytes`.
pub const M: u64 = 1_048_576;
/// `U = (5 + M) + 2 + 1`; the semantic budget `B = U` (Section 7.3).
pub const U: u64 = (READ_LOOKUP + READ_PER_BYTE * M) + COMPARISON + GUARD;
const _: () = assert!(U == 1_048_584);
/// Five-byte success: `(5 + 5) + 2 + 1`.
pub const C_FIVE: u64 = (READ_LOOKUP + READ_PER_BYTE * 5) + COMPARISON + GUARD;
const _: () = assert!(C_FIVE == 13);
/// A read failure: the lookup fee alone; comparison and guard are inactive.
pub const C_FAILURE: u64 = READ_LOOKUP;
const _: () = assert!(C_FAILURE == 5);

/// Specification Table 15, vector T1: value `alpha`, read `atom(a)`, `C = 13`.
pub const VECTOR_T1: &str = "af572794ee2d1c1449a4e7f16b250908e31a34ec8e88c6eebbacf80c8220bbde";
/// Specification Table 15, vector T3: failure `missing`, read `atom_absent(a')`,
/// `C = 5`.
pub const VECTOR_T3: &str = "6332d4636c7ae7954d0598bbb285f3641cbda33b161432a12df08a05ec2c71ba";

/// The typed addresses of Table 15: `a = (01^32, 02^32, 03^32)` and
/// `a' = (01^32, 09^32, 03^32)`.
pub const WARP: [u8; 32] = [0x01; 32];
pub const NODE_A: [u8; 32] = [0x02; 32];
pub const NODE_A_ABSENT: [u8; 32] = [0x09; 32];
pub const ATOM_TYPE: [u8; 32] = [0x03; 32];
/// The five-byte atom of W9's "five bytes" case.
pub const FIVE_BYTES: &[u8] = b"alpha";

pub fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap())
        .collect()
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut text, byte| {
        write!(text, "{byte:02x}").unwrap();
        text
    })
}

/// The package the chain compiled in this build, never a retained copy.
pub fn compiled_package() -> Vec<u8> {
    let path = env::var("JEDIT_BOUNDED_READ_PACKAGE").expect("the chain names the package");
    let bytes = fs::read(path).expect("compiled package");
    assert_eq!(hex(&Sha256::digest(&bytes)), ECHO_FIXTURE_SHA256);
    bytes
}

/// BLAKE3 over `echo:operation-profile:v1\0`, the label length as 8
/// little-endian bytes, and the label (Echo ruling C006, Table 29 caption).
pub fn profile_digest(label: &str) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"echo:operation-profile:v1\0");
    hasher.update(&(label.len() as u64).to_le_bytes());
    hasher.update(label.as_bytes());
    *hasher.finalize().as_bytes()
}

/// Admits exactly the package whose bytes are `pinned`.
pub fn admission_policy(pinned: &[u8]) -> EchoOperationAdmissionPolicy {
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

/// What the node at the read address holds.
#[derive(Clone, Copy)]
pub enum Stored {
    /// The five-byte `alpha` atom at `NODE_A`.
    Alpha,
    /// Nothing at `NODE_A_ABSENT`.
    Absent,
}

impl Stored {
    pub fn node(self) -> [u8; 32] {
        match self {
            Self::Alpha => NODE_A,
            Self::Absent => NODE_A_ABSENT,
        }
    }
}

/// One worldline over `stored`, with a WAL; Echo recovers a worldline whose
/// WAL already holds commits when the host enables it.
pub struct Host {
    pub host: TrustedRuntimeHost,
    pub head: WriterHeadKey,
}

pub fn host(stored: Stored, wal: &TrustedRuntimeWalConfig) -> Host {
    let warp_id = WarpId(WARP);
    let root = make_node_id("jedit-root");
    let mut store = GraphStore::new(warp_id);
    store.insert_node(
        root,
        NodeRecord {
            ty: make_type_id("jedit-root"),
        },
    );
    if matches!(stored, Stored::Alpha) {
        store.insert_node(
            NodeId(NODE_A),
            NodeRecord {
                ty: make_type_id("node"),
            },
        );
        store.set_node_attachment(
            NodeId(NODE_A),
            Some(AttachmentValue::Atom(AtomPayload::new(
                TypeId(ATOM_TYPE),
                FIVE_BYTES.to_vec().into(),
            ))),
        );
    }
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
    host.enable_runtime_wal(wal.clone()).expect("runtime WAL");
    Host { host, head }
}

pub fn text(value: &str) -> Value {
    Value::Text(value.to_owned())
}

pub fn record(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Map(
        fields
            .into_iter()
            .map(|(key, value)| (text(key), value))
            .collect(),
    )
}

pub fn field(value: &Value, key: &str) -> Value {
    let Value::Map(entries) = value else {
        panic!("expected a map around {key}");
    };
    entries
        .iter()
        .find_map(|(name, value)| (name == &text(key)).then(|| value.clone()))
        .unwrap_or_else(|| panic!("missing field {key}"))
}

/// The eleven-field package's invocation of Echo ruling C006: the ten-field
/// bounded-read invocation with `semantic_budget = {tariff, units}` and a
/// `read_aperture` of the one node the read addresses. Echo has no public
/// constructor for the kind, so the client encodes it; `evaluation_basis` and
/// `delegated_budget` come from a public encoding Echo already produces for the
/// same head, as in Echo's W9 test.
pub fn invocation_bytes(
    host: &Host,
    installed: &InstalledEchoOperation,
    stored: Stored,
    grant_identity: [u8; 32],
    expected: &[u8],
    budget: u64,
) -> Vec<u8> {
    let node = stored.node();
    let basis = host
        .host
        .echo_operation_evaluation_basis_v1(
            host.head,
            EchoOperationApplicationBasisV1::new(
                profile_digest("echo.operation.basis.compiler-produced-bounded-read/v1"),
                node,
            ),
        )
        .expect("Echo resolves the current parent basis");
    let carrier = EchoOperationInvocation::anchored_node_attachment_compare_and_set(
        installed.package_id(),
        installed.operation_coordinate(),
        basis,
        grant_identity,
        installed.budget_ceiling(),
        NodeKey {
            warp_id: WarpId(WARP),
            local_id: NodeId(node),
        },
        [0; 32],
        Vec::new(),
    )
    .to_canonical_bytes()
    .expect("public encoding");
    let carrier = decode_canonical_cbor_v1(&carrier).unwrap();
    let address = record([
        ("warpId", Value::Bytes(WARP.to_vec())),
        ("nodeId", Value::Bytes(node.to_vec())),
        ("typeId", Value::Bytes(ATOM_TYPE.to_vec())),
    ]);
    let input = encode_canonical_cbor_v1(&record([
        ("address", address),
        ("expected", Value::Bytes(expected.to_vec())),
    ]))
    .unwrap();
    encode_canonical_cbor_v1(&record([
        ("schema", text("echo.operation-invocation/v1")),
        ("kind", text("compiler-produced-bounded-read/v1")),
        (
            "authority_grant_identity",
            Value::Bytes(grant_identity.to_vec()),
        ),
        ("delegated_budget", field(&carrier, "delegated_budget")),
        ("evaluation_basis", field(&carrier, "evaluation_basis")),
        ("operation_coordinate", text(COORDINATE)),
        (
            "package_id",
            Value::Bytes(installed.package_id().as_hash().to_vec()),
        ),
        ("application_input_bytes", Value::Bytes(input)),
        (
            "semantic_budget",
            record([
                ("tariff", text(TARIFF)),
                ("units", Value::Integer(budget.into())),
            ]),
        ),
        (
            "read_aperture",
            Value::Array(vec![record([
                ("node_id", Value::Bytes(node.to_vec())),
                ("warp_id", Value::Bytes(WARP.to_vec())),
            ])]),
        ),
    ]))
    .unwrap()
}

/// A durably submitted Action, before the tick.
pub struct Submitted {
    pub host: Host,
    pub submission: [u8; 32],
}

/// What Echo's public path returned for one submission.
pub struct Reached {
    pub host: Host,
    pub submission: [u8; 32],
    pub outcome: EchoOperationActionOutcomeV1,
}

/// Admits and installs the package Jim compiled and a read-atoms grant over
/// the whole worldline, wraps the invocation in an Action with semantic budget
/// `budget`, and submits it durably. Every step is a public entry point.
pub fn submit(
    stored: Stored,
    expected: &[u8],
    wal: &TrustedRuntimeWalConfig,
    budget: u64,
) -> Submitted {
    let package = compiled_package();
    let mut host = host(stored, wal);
    let admitted = host
        .host
        .admit_echo_operation_package(&admission_policy(&package), package)
        .expect("Echo admits the package Jim compiled");
    let installed = host
        .host
        .install_admitted_echo_operation_package(admitted)
        .expect("Echo installs the package Jim compiled");
    let grant = EchoBoundedReadGrantV1::new(
        vec![EchoBoundedReadCapabilityV1::ReadAtoms],
        vec![EchoBoundedReadAuthorizationV1::WholeWorldline {
            worldline_id: host.head.worldline_id,
        }],
    )
    .expect("grant");
    let grant_identity = grant.identity();
    host.host
        .install_bounded_read_admission_v1(
            EchoOperationInvocationAdmissionPolicy::new(
                profile_digest(AUTHORITY_PROFILE),
                grant_identity,
                EchoOperationBudgetV1::new(u64::MAX, u64::MAX, u64::MAX),
            ),
            grant,
        )
        .expect("Echo installs the bounded-read grant");
    let invocation = invocation_bytes(&host, &installed, stored, grant_identity, expected, budget);
    let envelope =
        echo_operation_action_envelope_v1(IngressTarget::ExactHead { key: host.head }, invocation)
            .expect("Echo wraps the bounded-read invocation in an Action");
    let submission = host
        .host
        .app()
        .submit_intent_with_runtime_wal_ack(envelope)
        .expect("durable submission")
        .submission_id;
    Submitted { host, submission }
}

/// [`submit`] at `B = U`, then `tick_once`, then the Action outcome.
pub fn drive(stored: Stored, expected: &[u8], wal: &TrustedRuntimeWalConfig) -> Reached {
    let Submitted {
        mut host,
        submission,
    } = submit(stored, expected, wal, U);
    host.host.tick_once().expect("tick_once");
    let outcome = host
        .host
        .echo_operation_action_outcome_v1(&submission)
        .cloned()
        .expect("the tick settled the Action");
    Reached {
        host,
        submission,
        outcome,
    }
}

/// The retained observation for `submission`, through the public accessor.
pub fn observation(host: &Host, submission: &[u8; 32]) -> warp_core::AmbyteObservationV1 {
    match host
        .host
        .echo_operation_bounded_read_observation_v1(submission)
        .expect("the host holds an observation for the submission")
    {
        EchoBoundedReadObservationLookupV1::Retained(observation) => observation,
        EchoBoundedReadObservationLookupV1::ObservationBytesNotRetained(facts) => {
            panic!("the observation bytes were not retained: {facts:?}")
        }
    }
}

/// A directory of this invocation alone; the cases may run in parallel.
pub fn wal_directory(label: &str) -> std::path::PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!(
        "jedit-tick-{label}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&dir).expect("WAL directory");
    dir
}

pub fn address(node: [u8; 32]) -> warp_core::AmbyteTypedAddress {
    warp_core::AmbyteTypedAddress::new(WARP, node, ATOM_TYPE)
}
