//! Jim's ReplaceRange through Echo's Tick (jedit#436, goal items 3 and 4),
//! pinned to Echo main and Ambyte `bdf320bb` (see `Cargo.toml`).
//!
//! A schema-2 rope from the fixture set is seeded in Echo's graph store as the
//! worldline's state. Jim's `rope::edit_schedule` builds the edit schedule,
//! `encode_input` writes the invocation input, and the compiler-produced
//! ReplaceRange package (`tests/fixtures/replace-range-candidate`) is
//! admitted and installed under an admission policy that carries the
//! echo#1123 ceilings (2^29 steps, 256 MiB) as explicit configuration. The
//! edit is submitted as an authored-effect Action and committed by
//! `tick_once`.
//!
//! Two claims are kept apart. Receipt and history agreement shows Echo is
//! internally consistent. Agreement of the text read back from the committed
//! rope with a reference model (a byte splice of the fixture's before text)
//! shows the edit result is correct. Neither shows tariff conformance.
//!
//! Costs: `CHARGE <case>/<cold|warm> <tariff> units <n>` is the runtime
//! charge Echo's receipt records. A cold edit runs on a fresh host; a warm
//! edit is a second valid edit against the new canonical head on the same
//! host, with the package already prepared.
//!
//! Each phase is timed separately and printed as `PHASE <case> <name> <µs>`.
//! Host time is wall time; it measures no allocation.
//!
//! Recovery (echo#1279): a child process accepts the edit on a filesystem
//! WAL and aborts after acceptance or after the Tick; a fresh host on that
//! WAL must reach the receipt, state root and text of an uninterrupted run,
//! and apply nothing more on its next Tick.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::print_stdout,
    reason = "a proof harness fails loudly and reports to the terminal"
)]

use std::time::Instant;

use bytes::Bytes;
use echo_edict_canonical::{
    decode_canonical_cbor_v1 as decode, encode_canonical_cbor_v1 as encode, CanonicalValueV1 as V,
};
use jedit_echo_host::rope::edit_schedule::{
    edit_schedule, encode_input, ScheduleEdit, ScheduleTypes,
};
use serde_json::Value;
use warp_core::{
    edict_pure::EvaluationLimits, make_head_id, make_type_id, AtomPayload, AttachmentValue,
    EchoOperationActionOutcomeV1, EchoOperationAdmissionPolicy, EchoOperationApplicationBasisV1,
    EchoOperationBudgetV1, EchoOperationEffectHostPolicyV1, EchoOperationInvocationAdmissionPolicy,
    EdgeId, EdgeRecord, EngineBuilder, GraphStore, InboxPolicy, IngressTarget, NodeId, NodeRecord,
    PlaybackMode, TrustedRuntimeHost, TypeId, WarpId, WorldlineId, WorldlineRuntime,
    WorldlineState, WriterHead, WriterHeadKey,
};

type Hash = [u8; 32];

const FIXTURES: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/jedit/acceptance/replace-range-schema-2/replace-range-schema-2.fixtures.json"
));
const PACKAGE: &[u8] =
    include_bytes!("fixtures/replace-range-candidate/executable-operation-package.cbor");

/// The echo#1123 ceilings, as explicit configuration of the admission policy.
const CEILING_STEPS: u64 = 1 << 29;
const CEILING_ALLOCATED_BYTES: u64 = 256 * 1024 * 1024;
const TARIFF: &str = "ambyte-tariff/3";
/// The package's `effect_profile` bound `U` in tariff/3 units; the semantic
/// budget covers it exactly.
const SEMANTIC_UNITS: u64 = 50_516_401_070;
const MAX_RANGE_EDGES: u64 = 256;
const GRANT: Hash = [0x36; 32];

fn hash(domain: &[u8], bytes: &[u8]) -> Hash {
    let mut hasher = blake3::Hasher::new();
    hasher.update(domain);
    hasher.update(&(bytes.len() as u64).to_le_bytes());
    hasher.update(bytes);
    hasher.finalize().into()
}

fn t(value: &str) -> V {
    V::Text(value.to_owned())
}

fn map(fields: Vec<(&str, V)>) -> V {
    V::Map(fields.into_iter().map(|(k, v)| (t(k), v)).collect())
}

fn b(bytes: impl AsRef<[u8]>) -> V {
    V::Bytes(bytes.as_ref().to_vec())
}

fn field<'a>(value: &'a V, key: &str) -> &'a V {
    let V::Map(fields) = value else { panic!("map") };
    &fields
        .iter()
        .find(|(k, _)| *k == t(key))
        .unwrap_or_else(|| panic!("{key}"))
        .1
}

fn int(value: &V) -> u64 {
    let V::Integer(n) = value else {
        panic!("integer")
    };
    u64::try_from(*n).unwrap()
}

fn id(value: &Value) -> Hash {
    hex::decode(value.as_str().expect("hex id"))
        .unwrap()
        .try_into()
        .unwrap()
}

fn time<T>(case: &str, phase: &str, f: impl FnOnce() -> T) -> T {
    let start = Instant::now();
    let out = f();
    println!("PHASE {case} {phase} {}", start.elapsed().as_micros());
    out
}

/// What the package declares: coordinate, authority profile and budget.
struct Declared {
    coordinate: String,
    authority: Hash,
    budget: EchoOperationBudgetV1,
    identity: Hash,
}

fn declared() -> Declared {
    let package = decode(PACKAGE).expect("canonical package");
    let V::Text(coordinate) = field(&package, "operation_coordinate") else {
        panic!()
    };
    let V::Bytes(authority) = field(&package, "authority_profile_identity") else {
        panic!()
    };
    let ceiling = field(&package, "budget_ceiling");
    Declared {
        coordinate: coordinate.clone(),
        authority: authority.clone().try_into().unwrap(),
        budget: EchoOperationBudgetV1::new(
            int(field(ceiling, "steps")),
            int(field(ceiling, "read_bytes")),
            int(field(ceiling, "write_bytes")),
        ),
        identity: warp_core::echo_operation_package_id_v1(PACKAGE).as_hash(),
    }
}

fn limits() -> EvaluationLimits {
    EvaluationLimits {
        max_package_bytes: 2 * 1024 * 1024,
        max_input_bytes: 65_536,
        max_steps: CEILING_STEPS,
        max_allocated_bytes: CEILING_ALLOCATED_BYTES,
        max_output_bytes: 4096,
    }
}

struct Case {
    name: String,
    profile: Value,
    case: Value,
}

fn case(name: &str) -> Case {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let case = fixtures["rows"]
        .as_array()
        .unwrap()
        .iter()
        .chain(fixtures["additions"].as_array().unwrap())
        .find(|c| c["id"] == name)
        .unwrap_or_else(|| panic!("no case {name}"))
        .clone();
    Case {
        name: name.to_owned(),
        profile: fixtures["profile"].clone(),
        case,
    }
}

impl Case {
    fn ty(&self, group: &str, kind: &str) -> TypeId {
        TypeId(id(&self.profile[group][kind]["id"]))
    }

    fn warp(&self) -> WarpId {
        WarpId(id(&self.profile["warp"]["id"]))
    }

    fn store(&self) -> GraphStore {
        let basis = &self.case["basis"];
        let mut graph = GraphStore::new(self.warp());
        for node in basis["nodes"].as_array().unwrap() {
            let kind = node["type"].as_str().unwrap();
            let node_id = NodeId(id(&node["id"]));
            graph.insert_node(
                node_id,
                NodeRecord {
                    ty: self.ty("nodeTypes", kind),
                },
            );
            let atom = hex::decode(node["atomHex"].as_str().unwrap()).unwrap();
            graph.set_node_attachment(
                node_id,
                Some(AttachmentValue::Atom(AtomPayload {
                    type_id: self.ty("atomTypes", kind),
                    bytes: Bytes::from(atom),
                })),
            );
        }
        for edge in basis["edges"].as_array().unwrap() {
            let from = NodeId(id(&edge["from"]));
            graph.insert_edge(
                from,
                EdgeRecord {
                    id: EdgeId(id(&edge["id"])),
                    from,
                    to: NodeId(id(&edge["to"])),
                    ty: self.ty("edgeTypes", edge["type"].as_str().unwrap()),
                },
            );
        }
        graph
    }

    fn schedule_types(&self) -> ScheduleTypes {
        ScheduleTypes {
            leaf: self.ty("nodeTypes", "Leaf"),
            branch: self.ty("nodeTypes", "Branch"),
            root: self.ty("edgeTypes", "root"),
            left: self.ty("edgeTypes", "left"),
            right: self.ty("edgeTypes", "right"),
        }
    }

    fn buffer(&self) -> NodeId {
        NodeId(id(&self.case["invocation"]["bufferId"]))
    }

    /// The fixture's own edit.
    fn edit(&self) -> Edit {
        let inv = &self.case["invocation"];
        Edit {
            basis_head: NodeId(id(&inv["basisHeadId"])),
            start: inv["startByte"].as_str().unwrap().parse().unwrap(),
            end: inv["endByte"].as_str().unwrap().parse().unwrap(),
            replacement: hex::decode(inv["replacementHex"].as_str().unwrap()).unwrap(),
        }
    }

    fn text(&self, key: &str) -> Vec<u8> {
        hex::decode(self.case["text"][key].as_str().unwrap()).unwrap()
    }

    /// Jim's schedule and the invocation input for `edit`, each phase timed.
    fn input(&self, label: &str, graph: &GraphStore, edit: &Edit) -> Vec<u8> {
        let edit = ScheduleEdit {
            buffer_id: self.buffer(),
            basis_head_id: edit.basis_head,
            start_byte: edit.start,
            end_byte: edit.end,
            replacement: &edit.replacement,
        };
        let schedule = time(label, "schedule-build", || {
            edit_schedule(graph, self.schedule_types(), &edit).expect("schedule")
        });
        let input = time(label, "input-encoding", || {
            encode_input(graph.warp_id(), &edit, &schedule)
        });
        println!("INPUT {label} {} bytes", input.len());
        input
    }

    /// The single target of `from`'s edge of type `kind`, if any.
    fn out(&self, store: &GraphStore, from: NodeId, kind: &str) -> Option<NodeId> {
        let ty = self.ty("edgeTypes", kind);
        let mut targets = store.edges_from(&from).filter(|e| e.ty == ty);
        let target = targets.next().map(|e| e.to);
        assert!(targets.next().is_none(), "{kind}: more than one edge");
        target
    }

    fn canonical_head(&self, store: &GraphStore) -> NodeId {
        self.out(store, self.buffer(), "canonicalHead")
            .expect("the buffer has a canonical head")
    }

    /// The buffer's text, read back from the rope its canonical head names:
    /// the in-order concatenation of its leaves' bytes.
    fn rope_text(&self, store: &GraphStore) -> Vec<u8> {
        let mut text = Vec::new();
        if let Some(root) = self.out(store, self.canonical_head(store), "root") {
            self.walk(store, root, &mut text);
        }
        text
    }

    fn walk(&self, store: &GraphStore, node: NodeId, text: &mut Vec<u8>) {
        let ty = store.node(&node).expect("rope node").ty;
        if ty == self.ty("nodeTypes", "Leaf") {
            let Some(AttachmentValue::Atom(atom)) = store.node_attachment(&node) else {
                panic!("leaf without an atom");
            };
            let atom = decode(&atom.bytes).unwrap();
            let V::Bytes(bytes) = field(&atom, "bytes") else {
                panic!("leaf bytes");
            };
            text.extend_from_slice(bytes);
        } else if ty == self.ty("nodeTypes", "Branch") {
            self.walk(store, self.out(store, node, "left").expect("left"), text);
            self.walk(store, self.out(store, node, "right").expect("right"), text);
        } else {
            panic!("rope node of an unexpected type");
        }
    }
}

/// One ReplaceRange edit against a basis head.
struct Edit {
    basis_head: NodeId,
    start: u64,
    end: u64,
    replacement: Vec<u8>,
}

impl Edit {
    /// The reference model: `text` with `[start, end)` replaced.
    fn apply(&self, text: &[u8]) -> Vec<u8> {
        let start = usize::try_from(self.start).unwrap();
        let end = usize::try_from(self.end).unwrap();
        [&text[..start], &self.replacement[..], &text[end..]].concat()
    }
}

struct Proof {
    host: TrustedRuntimeHost,
    head: WriterHeadKey,
    declared: Declared,
    wal: bool,
}

/// A host whose worldline holds the case's rope. With `wal`, the filesystem
/// WAL at that path is opened (and recovered) first. With `install`, the
/// package is admitted and installed; a recovering host leaves that to the
/// WAL.
fn open(case: &Case, wal: Option<&std::path::Path>, install: bool) -> Proof {
    let store = case.store();
    let root = case.buffer();
    let head = WriterHeadKey {
        worldline_id: WorldlineId::from_bytes(hash(
            b"jim.replace-range.worldline\0",
            case.name.as_bytes(),
        )),
        head_id: make_head_id("jim.replace-range.writer"),
    };
    let mut runtime = WorldlineRuntime::new();
    runtime
        .register_worldline(
            head.worldline_id,
            WorldlineState::from_root_store(store.clone(), root).unwrap(),
        )
        .unwrap();
    runtime
        .register_writer_head(WriterHead::with_routing(
            head,
            PlaybackMode::Play,
            InboxPolicy::AcceptAll,
            None,
            true,
        ))
        .unwrap();
    let engine = EngineBuilder::new(store, root).workers(1).build();
    let mut host = TrustedRuntimeHost::new(runtime, engine).expect("host");
    if let Some(path) = wal {
        host.enable_runtime_wal(warp_core::TrustedRuntimeWalConfig::filesystem(path))
            .expect("WAL");
    }
    let declared = declared();
    if install {
        time(&case.name, "admission-preparation-cold", || {
            let policy = EchoOperationAdmissionPolicy::exact(
                declared.identity,
                &declared.coordinate,
                declared.authority,
                declared.budget,
            )
            .with_effect_host_policy(EchoOperationEffectHostPolicyV1::new(
                MAX_RANGE_EDGES,
                make_type_id("jim.replace-range.absent"),
                limits(),
            ));
            let admitted = host
                .admit_echo_operation_package(&policy, PACKAGE.to_vec())
                .unwrap_or_else(|e| panic!("FIRST FAILURE admission: {e:?}"));
            host.install_admitted_echo_operation_package(admitted)
                .unwrap_or_else(|e| panic!("FIRST FAILURE installation: {e:?}"))
        });
    }
    host.install_echo_operation_action_admission_policy_v1(
        EchoOperationInvocationAdmissionPolicy::new(declared.authority, GRANT, declared.budget),
    );
    Proof {
        host,
        head,
        declared,
        wal: wal.is_some(),
    }
}

/// What a fresh process sees of a worldline: state root, commit id and tick.
type Basis = (Hash, Hash, u64);

impl Proof {
    fn application(input: &[u8]) -> EchoOperationApplicationBasisV1 {
        EchoOperationApplicationBasisV1::new(
            hash(
                b"echo:operation-profile:v1\0",
                b"echo.operation.basis.edict-effect/v1",
            ),
            hash(b"echo:operation-edict-effect-basis:v1\0", input),
        )
    }

    fn basis(&self) -> Basis {
        let basis = self
            .host
            .echo_operation_evaluation_basis_v1(self.head, Self::application(b""))
            .expect("basis");
        (
            basis.state_root(),
            basis.commit_id(),
            basis.worldline_tick().as_u64(),
        )
    }

    fn invocation(&self, input: &[u8]) -> Vec<u8> {
        let basis = self
            .host
            .echo_operation_evaluation_basis_v1(self.head, Self::application(input))
            .expect("basis");
        let app = basis.application_basis();
        let budget = self.declared.budget;
        // A package without an effect profile admits no semantic budget, so
        // `JIM_436_NO_SEMANTIC_BUDGET` probes the next phase without one.
        let semantic = std::env::var_os("JIM_436_NO_SEMANTIC_BUDGET").is_none();
        let mut fields = vec![
            ("schema", t("echo.operation-invocation/v1")),
            ("kind", t("edict-effect-program/v1")),
            ("package_id", b(self.declared.identity)),
            ("operation_coordinate", t(&self.declared.coordinate)),
            ("authority_grant_identity", b(GRANT)),
            (
                "delegated_budget",
                map(vec![
                    ("steps", V::Integer(budget.steps().into())),
                    ("read_bytes", V::Integer(budget.read_bytes().into())),
                    ("write_bytes", V::Integer(budget.write_bytes().into())),
                ]),
            ),
            ("application_input_bytes", V::Bytes(input.to_vec())),
            (
                "evaluation_basis",
                map(vec![
                    ("worldline_id", b(self.head.worldline_id.as_bytes())),
                    ("head_id", b(self.head.head_id.as_bytes())),
                    (
                        "worldline_tick",
                        V::Integer(basis.worldline_tick().as_u64().into()),
                    ),
                    (
                        "commit_global_tick",
                        basis
                            .commit_global_tick()
                            .map_or(V::Null, |tick| V::Integer(tick.as_u64().into())),
                    ),
                    ("state_root", b(basis.state_root())),
                    ("commit_id", b(basis.commit_id())),
                    (
                        "application_basis_schema_identity",
                        b(app.schema_identity()),
                    ),
                    ("application_basis_value_identity", b(app.value_identity())),
                ]),
            ),
        ];
        if semantic {
            fields.push((
                "semantic_budget",
                map(vec![
                    ("tariff", t(TARIFF)),
                    ("units", V::Integer(SEMANTIC_UNITS.into())),
                ]),
            ));
        }
        encode(&map(fields)).unwrap()
    }

    /// Submit the edit as an Action; on a WAL host, acceptance is durable
    /// when this returns.
    fn accept(&mut self, label: &str, input: &[u8]) -> Hash {
        let bytes = self.invocation(input);
        if let Err(error) = self.host.admit_echo_operation_invocation(
            &EchoOperationInvocationAdmissionPolicy::new(
                self.declared.authority,
                GRANT,
                self.declared.budget,
            ),
            &bytes,
        ) {
            println!("INVOCATION-ADMISSION {label} {error:?}");
        }
        let envelope = warp_core::echo_operation_action_envelope_v1(
            IngressTarget::ExactHead { key: self.head },
            bytes,
        )
        .expect("Action envelope");
        time(label, "submission", || {
            if self.wal {
                self.host
                    .app()
                    .submit_intent_with_runtime_wal_ack(envelope)
                    .expect("durably submitted")
                    .submission_id
            } else {
                self.host
                    .app()
                    .submit_intent(envelope)
                    .expect("submitted")
                    .submission_id
            }
        })
    }

    fn tick(&mut self, label: &str) {
        time(label, "tick-evaluation-settlement", || {
            self.host.tick_once().expect("tick_once")
        });
    }

    fn submit(&mut self, label: &str, input: &[u8]) -> Hash {
        let id = self.accept(label, input);
        self.tick(label);
        id
    }

    fn store(&self) -> GraphStore {
        let state = self
            .host
            .runtime()
            .worldlines()
            .get(&self.head.worldline_id)
            .unwrap()
            .state();
        state.store(&state.root().warp_id).unwrap().clone()
    }

    /// Internal consistency only: the Action committed, and its receipt's
    /// commit id is Echo's history tip. Says nothing about the text.
    fn assert_receipt(&self, label: &str, submission: &Hash) -> EchoOperationActionOutcomeV1 {
        let outcome = self.host.echo_operation_action_outcome_v1(submission);
        let Some(EchoOperationActionOutcomeV1::Effect(result)) = &outcome else {
            panic!(
                "FIRST FAILURE {label} tick: outcome {outcome:?}, admission obstruction {:?}, intent {:?}",
                self.host.echo_operation_action_admission_obstruction_v1(submission),
                self.host.runtime().observe_intent_outcome(submission),
            );
        };
        println!(
            "CHARGE {label} {} units {}",
            result.charge().tariff(),
            result.charge().units()
        );
        let warp_core::EchoOperationEffectArmV1::Committed { .. } = result.arm() else {
            panic!("FIRST FAILURE {label} tick: effect arm {:?}", result.arm());
        };
        let Some(warp_core::EchoOperationActionCoordinateV1::Commit(decided)) = result.coordinate()
        else {
            panic!("{label}: committed effect without a commit coordinate");
        };
        let tip = self
            .host
            .provenance()
            .tip_ref(self.head.worldline_id)
            .unwrap()
            .expect("a tip");
        assert_eq!(
            decided.commit_id(),
            tip.commit_hash,
            "{label}: receipt commit id is the history tip"
        );
        outcome.cloned().unwrap()
    }
}

/// Result correctness: the text read back from the committed rope is the
/// reference model's, and every node the fixture expects exists with its
/// atom.
fn assert_result(case: &Case, store: &GraphStore, expected: &[u8]) {
    assert_eq!(
        String::from_utf8_lossy(&case.rope_text(store)),
        String::from_utf8_lossy(expected),
        "{}: committed rope text is the reference model's",
        case.name
    );
}

fn assert_created_nodes(case: &Case, store: &GraphStore) {
    for node in case.case["expected"]["createdNodes"].as_array().unwrap() {
        let node_id = NodeId(id(&node["id"]));
        let Some(AttachmentValue::Atom(atom)) = store.node_attachment(&node_id) else {
            panic!("{}: expected node {} missing", case.name, node["id"]);
        };
        assert_eq!(
            hex::encode(&atom.bytes),
            node["atomHex"].as_str().unwrap(),
            "node {}",
            node["id"]
        );
    }
}

/// The fixture's edit, cold: a fresh host, the package admitted and
/// prepared, one Tick.
fn cold(name: &str) -> (Case, Proof, Hash) {
    let case = case(name);
    let total = Instant::now();
    let mut proof = open(&case, None, true);
    let basis = case.store();
    assert_eq!(
        case.rope_text(&basis),
        case.text("beforeHex"),
        "the seeded rope holds the fixture's text"
    );
    let input = case.input(&format!("{name}/cold"), &basis, &case.edit());
    let submission = proof.submit(&format!("{name}/cold"), &input);
    println!("PHASE {name}/cold total {}", total.elapsed().as_micros());
    (case, proof, submission)
}

/// Item 3: an edit inside one leaf.
#[test]
fn one_leaf_edit_commits_through_tick_once() {
    let (_, proof, submission) = cold("middle-ascii-insert");
    proof.assert_receipt("middle-ascii-insert/cold", &submission);
}

/// Item 4: an edit that crosses a leaf boundary and rebalances.
#[test]
fn boundary_edit_commits_through_tick_once() {
    let (_, proof, submission) = cold("cross-leaf-rebalance");
    proof.assert_receipt("cross-leaf-rebalance/cold", &submission);
}

fn result_is_reference(name: &str) {
    let (case, proof, _) = cold(name);
    let store = proof.store();
    // Oracle: the splice of the fixture's before text, checked against the
    // fixture's specified after text.
    let expected = case.edit().apply(&case.text("beforeHex"));
    assert_eq!(
        expected,
        case.text("afterHex"),
        "reference model and fixture agree"
    );
    assert_result(&case, &store, &expected);
    assert_created_nodes(&case, &store);
}

#[test]
fn one_leaf_edit_text_is_the_reference_model() {
    result_is_reference("middle-ascii-insert");
}

#[test]
fn boundary_edit_text_is_the_reference_model() {
    result_is_reference("cross-leaf-rebalance");
}

/// A warm edit: after the cold edit commits, a second valid edit (one
/// byte inserted at byte 3) against the new canonical head, on the same
/// host with the package already prepared.
fn warm(name: &str) {
    let (case, mut proof, _) = cold(name);
    let store = proof.store();
    let before = case.rope_text(&store);
    println!("DOC {name} {} bytes", before.len());
    let edit = Edit {
        basis_head: case.canonical_head(&store),
        start: 3,
        end: 3,
        replacement: b"Q".to_vec(),
    };
    let label = format!("{name}/warm");
    let total = Instant::now();
    let input = case.input(&label, &store, &edit);
    let submission = proof.submit(&label, &input);
    println!("PHASE {label} total {}", total.elapsed().as_micros());
    proof.assert_receipt(&label, &submission);
    assert_result(&case, &proof.store(), &edit.apply(&before));
}

/// Small document: 6 bytes after the cold edit.
#[test]
fn warm_edit_on_a_small_document_commits_with_the_reference_text() {
    warm("middle-ascii-insert");
}

/// Larger document within the envelope: 8,192 bytes after the cold edit.
#[test]
fn warm_edit_on_a_larger_document_commits_with_the_reference_text() {
    warm("cross-leaf-rebalance");
}

// Recovery. A child process (this test binary, re-run on
// `wal_writer_child`) opens a filesystem WAL, durably accepts the edit and
// aborts at a WAL boundary: after acceptance before the Tick, or after the
// Tick. This process then opens a fresh host on that WAL.

const ENV_CASE: &str = "JIM_436_CASE";
const ENV_WAL: &str = "JIM_436_WAL";
const ENV_KILL: &str = "JIM_436_KILL";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kill {
    AfterAcceptance,
    AfterTick,
}

impl Kill {
    fn as_str(self) -> &'static str {
        match self {
            Kill::AfterAcceptance => "after-acceptance",
            Kill::AfterTick => "after-tick",
        }
    }
}

/// The writer of `recovery_*`; does nothing unless its parent set the
/// environment.
#[test]
#[ignore = "the child process of recovery_*; runs only under JIM_436_WAL"]
fn wal_writer_child() {
    let (Some(name), Some(dir), Some(kill)) = (
        std::env::var_os(ENV_CASE),
        std::env::var_os(ENV_WAL),
        std::env::var_os(ENV_KILL),
    ) else {
        return;
    };
    let case = case(name.to_str().unwrap());
    let mut proof = open(&case, Some(std::path::Path::new(&dir)), true);
    let label = format!("{}/writer", case.name);
    let input = case.input(&label, &case.store(), &case.edit());
    proof.accept(&label, &input);
    if kill != Kill::AfterAcceptance.as_str() {
        proof.tick(&label);
    }
    println!("KILLED {}", kill.to_str().unwrap());
    std::process::abort();
}

fn kill_writer(case: &Case, dir: &std::path::Path, kill: Kill) {
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "wal_writer_child",
            "--exact",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(ENV_CASE, &case.name)
        .env(ENV_WAL, dir)
        .env(ENV_KILL, kill.as_str())
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        !output.status.success() && stdout.contains(&format!("KILLED {}", kill.as_str())),
        "the writer is killed at {kill:?}: {:?}\n{stdout}\n{}",
        output.status,
        String::from_utf8_lossy(&output.stderr)
    );
}

/// Recovery at a WAL boundary, exactly once: a fresh process recovers the
/// edit to the receipt, state root and text of an uninterrupted run, and a
/// further Tick applies nothing.
fn recover(name: &str, kill: Kill) {
    let case = case(name);
    let label = format!("{name}/{}", kill.as_str());
    let (submission, reference, reference_basis) = {
        let dir = tempfile::tempdir().unwrap();
        let mut proof = open(&case, Some(dir.path()), true);
        let input = case.input(&format!("{name}/reference"), &case.store(), &case.edit());
        let submission = proof.submit(&format!("{name}/reference"), &input);
        let outcome = proof.assert_receipt(&format!("{name}/reference"), &submission);
        (submission, outcome, proof.basis())
    };
    let expected = case.edit().apply(&case.text("beforeHex"));

    let dir = tempfile::tempdir().unwrap();
    kill_writer(&case, dir.path(), kill);
    let mut fresh = time(&label, "recovery", || open(&case, Some(dir.path()), false));
    if kill == Kill::AfterAcceptance {
        assert!(
            fresh
                .host
                .echo_operation_action_outcome_v1(&submission)
                .is_none(),
            "{label}: accepted, not yet decided"
        );
        fresh.tick(&label);
    }
    let outcome = fresh.assert_receipt(&label, &submission);
    assert_eq!(
        outcome, reference,
        "{label}: receipt of an uninterrupted run"
    );
    assert_eq!(
        fresh.basis(),
        reference_basis,
        "{label}: state root, commit and tick of an uninterrupted run"
    );
    assert_result(&case, &fresh.store(), &expected);

    fresh.host.tick_once().expect("an idle Tick");
    assert_eq!(
        fresh.basis(),
        reference_basis,
        "{label}: never applied twice"
    );
    assert_result(&case, &fresh.store(), &expected);
}

#[test]
fn recovery_one_leaf_edit_after_acceptance_applies_exactly_once() {
    recover("middle-ascii-insert", Kill::AfterAcceptance);
}

#[test]
fn recovery_one_leaf_edit_after_tick_applies_exactly_once() {
    recover("middle-ascii-insert", Kill::AfterTick);
}

#[test]
fn recovery_boundary_edit_after_acceptance_applies_exactly_once() {
    recover("cross-leaf-rebalance", Kill::AfterAcceptance);
}

#[test]
fn recovery_boundary_edit_after_tick_applies_exactly_once() {
    recover("cross-leaf-rebalance", Kill::AfterTick);
}
