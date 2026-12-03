//! Jim's ReplaceRange through Echo's Tick (jedit#436, goal items 3 and 4),
//! against pinned candidates.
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
//! internally consistent. Agreement with the fixture's `expected` nodes shows
//! the edit result is correct. Neither shows tariff conformance.
//!
//! Each phase is timed separately and printed as `PHASE <case> <name> <µs>`.
//! Host time is wall time; nothing here measures allocation or tariff units.
//!
//! WAL recovery is blocked by echo#1227: echo#1267 refuses effect Actions
//! on a WAL host. `recovery_*` are written to run once it lands.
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
    EdgeId, EdgeRecord, EngineBuilder, GraphStore, InboxPolicy, IngressTarget,
    InstalledEchoOperation, NodeId, NodeRecord, PlaybackMode, TrustedRuntimeHost, TypeId, WarpId,
    WorldlineId, WorldlineRuntime, WorldlineState, WriterHead, WriterHeadKey,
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

    /// Jim's schedule and the invocation input, each phase timed.
    fn input(&self, graph: &GraphStore) -> Vec<u8> {
        let inv = &self.case["invocation"];
        let replacement = hex::decode(inv["replacementHex"].as_str().unwrap()).unwrap();
        let edit = ScheduleEdit {
            buffer_id: self.buffer(),
            basis_head_id: NodeId(id(&inv["basisHeadId"])),
            start_byte: inv["startByte"].as_str().unwrap().parse().unwrap(),
            end_byte: inv["endByte"].as_str().unwrap().parse().unwrap(),
            replacement: &replacement,
        };
        let schedule = time(&self.name, "schedule-build", || {
            edit_schedule(graph, self.schedule_types(), &edit).expect("schedule")
        });
        let input = time(&self.name, "input-encoding", || {
            encode_input(graph.warp_id(), &edit, &schedule)
        });
        println!("INPUT {} {} bytes", self.name, input.len());
        input
    }
}

struct Proof {
    host: TrustedRuntimeHost,
    head: WriterHeadKey,
    installed: InstalledEchoOperation,
    declared: Declared,
}

/// A host whose worldline holds the case's rope, with the package admitted
/// and installed. With `wal`, the filesystem WAL at that path is opened first.
fn open(case: &Case, wal: Option<&std::path::Path>) -> Proof {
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
    let installed = time(&case.name, "admission-preparation-cold", || {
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
    host.install_echo_operation_action_admission_policy_v1(
        EchoOperationInvocationAdmissionPolicy::new(declared.authority, GRANT, declared.budget),
    );
    Proof {
        host,
        head,
        installed,
        declared,
    }
}

impl Proof {
    fn invocation(&self, input: &[u8]) -> Vec<u8> {
        let application = EchoOperationApplicationBasisV1::new(
            hash(
                b"echo:operation-profile:v1\0",
                b"echo.operation.basis.edict-effect/v1",
            ),
            hash(b"echo:operation-edict-effect-basis:v1\0", input),
        );
        let basis = self
            .host
            .echo_operation_evaluation_basis_v1(self.head, application)
            .expect("basis");
        let app = basis.application_basis();
        let budget = self.declared.budget;
        // A package without an effect profile admits no semantic budget, so
        // `JIM_436_NO_SEMANTIC_BUDGET` probes the next phase without one.
        let semantic = std::env::var_os("JIM_436_NO_SEMANTIC_BUDGET").is_none();
        let mut fields = vec![
            ("schema", t("echo.operation-invocation/v1")),
            ("kind", t("edict-effect-program/v1")),
            ("package_id", b(self.installed.package_identity())),
            (
                "operation_coordinate",
                t(self.installed.operation_coordinate()),
            ),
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
                    ("commit_global_tick", V::Null),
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

    fn submit(&mut self, case: &Case, input: &[u8]) -> Hash {
        let bytes = self.invocation(input);
        if let Err(error) = self.host.admit_echo_operation_invocation(
            &EchoOperationInvocationAdmissionPolicy::new(
                self.declared.authority,
                GRANT,
                self.declared.budget,
            ),
            &bytes,
        ) {
            println!("INVOCATION-ADMISSION {} {error:?}", case.name);
        }
        let envelope = warp_core::echo_operation_action_envelope_v1(
            IngressTarget::ExactHead { key: self.head },
            bytes,
        )
        .expect("Action envelope");
        let id = time(&case.name, "submission", || {
            self.host
                .app()
                .submit_intent(envelope)
                .expect("submitted")
                .submission_id
        });
        time(&case.name, "tick-evaluation-settlement", || {
            self.host.tick_once().expect("tick_once")
        });
        id
    }

    fn store(&self) -> GraphStore {
        self.host
            .runtime()
            .worldlines()
            .get(&self.head.worldline_id)
            .unwrap()
            .state()
            .store(&self.host_warp())
            .unwrap()
            .clone()
    }

    fn host_warp(&self) -> WarpId {
        self.host
            .runtime()
            .worldlines()
            .get(&self.head.worldline_id)
            .unwrap()
            .state()
            .root()
            .warp_id
    }

    /// Committed, receipt agrees with the history tip (internal
    /// consistency), and every node the fixture expects was created with its
    /// atom (result correctness).
    fn assert_committed(&self, case: &Case, submission: &Hash) {
        let outcome = self.host.echo_operation_action_outcome_v1(submission);
        let Some(EchoOperationActionOutcomeV1::Effect(result)) = outcome else {
            panic!(
                "FIRST FAILURE {} tick: outcome {outcome:?}, admission obstruction {:?}, intent {:?}",
                case.name,
                self.host.echo_operation_action_admission_obstruction_v1(submission),
                self.host.runtime().observe_intent_outcome(submission),
            );
        };
        println!(
            "CHARGE {} {} units {}",
            case.name,
            result.charge().tariff(),
            result.charge().units()
        );
        let warp_core::EchoOperationEffectArmV1::Committed { .. } = result.arm() else {
            panic!(
                "FIRST FAILURE {} tick: effect arm {:?}",
                case.name,
                result.arm()
            );
        };
        let Some(warp_core::EchoOperationActionCoordinateV1::Commit(decided)) = result.coordinate()
        else {
            panic!(
                "{}: committed effect without a commit coordinate",
                case.name
            );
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
            "receipt commit id is the history tip"
        );
        let store = self.store();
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
}

fn prove(name: &str) {
    let case = case(name);
    let total = Instant::now();
    let mut proof = open(&case, None);
    let input = case.input(&case.store());
    let submission = proof.submit(&case, &input);
    proof.assert_committed(&case, &submission);
    println!("PHASE {name} total-cold {}", total.elapsed().as_micros());
}

/// Item 3: an edit inside one leaf.
#[test]
fn one_leaf_edit_commits_through_tick_once() {
    prove("middle-ascii-insert");
}

/// Item 4: an edit that crosses a leaf boundary and rebalances.
#[test]
fn boundary_edit_commits_through_tick_once() {
    prove("cross-leaf-rebalance");
}

/// Recovery after a WAL boundary, exactly once. Blocked by echo#1227:
/// echo#1267 refuses effect Actions on a WAL host.
#[test]
#[ignore = "blocked by echo#1227: echo#1267 refuses effect Actions on a WAL host"]
fn recovery_one_leaf_edit_applies_exactly_once() {
    recover("middle-ascii-insert");
}

#[test]
#[ignore = "blocked by echo#1227: echo#1267 refuses effect Actions on a WAL host"]
fn recovery_boundary_edit_applies_exactly_once() {
    recover("cross-leaf-rebalance");
}

fn recover(name: &str) {
    let case = case(name);
    let dir = tempfile::tempdir().unwrap();
    let (submission, tip) = {
        let mut proof = open(&case, Some(dir.path()));
        let input = case.input(&case.store());
        let submission = proof.submit(&case, &input);
        proof.assert_committed(&case, &submission);
        let tip = proof
            .host
            .provenance()
            .tip_ref(proof.head.worldline_id)
            .unwrap()
            .unwrap();
        (submission, tip.commit_hash)
    };
    let mut reopened = open(&case, Some(dir.path()));
    reopened.host.tick_once().expect("idle tick after recovery");
    reopened.assert_committed(&case, &submission);
    let after = reopened
        .host
        .provenance()
        .tip_ref(reopened.head.worldline_id)
        .unwrap()
        .unwrap();
    assert_eq!(
        after.commit_hash, tip,
        "recovery applies the edit exactly once"
    );
}
