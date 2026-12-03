//! Jim's edit-schedule builder (jedit#432 R5) against the reference TS
//! builder: for every schema-2 fixture case, the rope rows are installed in a
//! real Echo `GraphStore`, Jim's builder walks them, and the canonical
//! invocation input must equal the committed vector byte for byte.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "test code fails loudly"
)]

use bytes::Bytes;
use jedit_echo_host::rope::edit_schedule::{
    edit_schedule, encode_input, ScheduleEdit, ScheduleTypes,
};
use serde_json::Value;
use warp_core::{
    AtomPayload, AttachmentValue, EdgeId, EdgeRecord, GraphStore, NodeId, NodeRecord, TypeId,
    WarpId,
};

const FIXTURES: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/jedit/acceptance/replace-range-schema-2/replace-range-schema-2.fixtures.json"
));
const VECTORS: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/jedit/acceptance/replace-range-schema-2/edit-schedule-v1.vectors.json"
));

fn id(value: &Value) -> [u8; 32] {
    hex::decode(value.as_str().expect("hex id"))
        .expect("hex")
        .try_into()
        .expect("32 bytes")
}

fn store(profile: &Value, basis: &Value) -> GraphStore {
    let mut graph = GraphStore::new(WarpId(id(&profile["warp"]["id"])));
    for node in basis["nodes"].as_array().expect("nodes") {
        let kind = node["type"].as_str().expect("type");
        let node_id = NodeId(id(&node["id"]));
        graph.insert_node(
            node_id,
            NodeRecord {
                ty: TypeId(id(&profile["nodeTypes"][kind]["id"])),
            },
        );
        let atom = hex::decode(node["atomHex"].as_str().expect("atom")).expect("atom hex");
        let payload = AtomPayload {
            type_id: TypeId(id(&profile["atomTypes"][kind]["id"])),
            bytes: Bytes::from(atom),
        };
        graph.set_node_attachment(node_id, Some(AttachmentValue::Atom(payload)));
    }
    for edge in basis["edges"].as_array().expect("edges") {
        let kind = edge["type"].as_str().expect("type");
        let from = NodeId(id(&edge["from"]));
        graph.insert_edge(
            from,
            EdgeRecord {
                id: EdgeId(id(&edge["id"])),
                from,
                to: NodeId(id(&edge["to"])),
                ty: TypeId(id(&profile["edgeTypes"][kind]["id"])),
            },
        );
    }
    graph
}

#[test]
fn jims_builder_writes_the_reference_schedule_for_every_fixture_case() {
    let fixtures: Value = serde_json::from_str(FIXTURES).expect("fixtures");
    let vectors: Value = serde_json::from_str(VECTORS).expect("vectors");
    let profile = &fixtures["profile"];
    let ty = |group: &str, kind: &str| TypeId(id(&profile[group][kind]["id"]));
    let types = ScheduleTypes {
        leaf: ty("nodeTypes", "Leaf"),
        branch: ty("nodeTypes", "Branch"),
        root: ty("edgeTypes", "root"),
        left: ty("edgeTypes", "left"),
        right: ty("edgeTypes", "right"),
    };
    let rows = fixtures["rows"].as_array().expect("rows").iter();
    let cases: Vec<&Value> = rows
        .chain(fixtures["additions"].as_array().expect("additions"))
        .collect();
    let expected = vectors["vectors"].as_array().expect("vectors");
    assert_eq!(cases.len(), expected.len(), "one vector per fixture case");
    assert!(cases.len() >= 61);
    for (case, vector) in cases.iter().zip(expected) {
        assert_eq!(case["id"], vector["id"], "vectors follow the fixture order");
        let graph = store(profile, &case["basis"]);
        let invocation = &case["invocation"];
        let replacement = hex::decode(invocation["replacementHex"].as_str().unwrap()).unwrap();
        let edit = ScheduleEdit {
            buffer_id: NodeId(id(&invocation["bufferId"])),
            basis_head_id: NodeId(id(&invocation["basisHeadId"])),
            start_byte: invocation["startByte"].as_str().unwrap().parse().unwrap(),
            end_byte: invocation["endByte"].as_str().unwrap().parse().unwrap(),
            replacement: &replacement,
        };
        let schedule = edit_schedule(&graph, types, &edit).expect("schedule");
        let input = encode_input(graph.warp_id(), &edit, &schedule);
        assert_eq!(
            hex::encode(input),
            vector["inputHex"].as_str().unwrap(),
            "case {}",
            case["id"]
        );
    }
}
