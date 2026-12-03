//! The worldline a session reads: its facts, writer head, engine and WAL.

use std::path::Path;

use warp_core::{
    make_head_id, make_node_id, make_type_id, AtomPayload, AttachmentValue, EngineBuilder,
    GraphStore, InboxPolicy, NodeId, NodeKey, NodeRecord, PlaybackMode, SchedulerKind,
    TrustedRuntimeHost, TrustedRuntimeWalConfig, TypeId, WarpId, WorldlineId, WorldlineRuntime,
    WorldlineState, WriterHead, WriterHeadKey,
};

use super::wire::{parse32, parse_bytes, Attachment, Fact, NodeAddress};
use super::{echo, ENGINE_ROOT_LABEL, HEAD_LABEL, NODE_TYPE_LABEL, ROOT_LABEL, SESSION_DOMAIN};
use crate::error::{HostError, HostResult};
use crate::identity::hash_bytes;

pub fn node_key(node: &NodeAddress) -> HostResult<NodeKey> {
    Ok(NodeKey {
        warp_id: WarpId(parse32("warpId", &node.warp_id)?),
        local_id: NodeId(parse32("nodeId", &node.node_id)?),
    })
}

/// One worldline holding `facts`, with a filesystem WAL at `wal`. Echo recovers
/// the settled outcomes of an earlier run when the WAL is enabled.
pub fn worldline(
    facts: &[Fact],
    wal: &Path,
    session_key: &str,
) -> HostResult<(TrustedRuntimeHost, WriterHeadKey, Vec<[u8; 32]>)> {
    let first = facts
        .first()
        .ok_or_else(|| HostError::InvalidRequest("a session needs at least one fact".to_owned()))?;
    let warp_id = WarpId(parse32("warpId", &first.warp_id)?);
    let root = make_node_id(ROOT_LABEL);
    let mut store = GraphStore::new(warp_id);
    store.insert_node(
        root,
        NodeRecord {
            ty: make_type_id(ROOT_LABEL),
        },
    );
    let mut nodes = Vec::new();
    for fact in facts {
        if WarpId(parse32("warpId", &fact.warp_id)?) != warp_id {
            return Err(HostError::InvalidRequest(
                "a session holds one warp".to_owned(),
            ));
        }
        let node = NodeId(parse32("nodeId", &fact.node_id)?);
        nodes.push(node.0);
        let attachment = match &fact.attachment {
            Attachment::Atom { type_id, bytes_hex } => {
                Some(AttachmentValue::Atom(AtomPayload::new(
                    TypeId(parse32("typeId", type_id)?),
                    parse_bytes("bytesHex", bytes_hex)?.into(),
                )))
            }
            Attachment::Descend => Some(AttachmentValue::Descend(warp_id)),
            Attachment::Absent => None,
        };
        if attachment.is_some() {
            store.insert_node(
                node,
                NodeRecord {
                    ty: make_type_id(NODE_TYPE_LABEL),
                },
            );
            store.set_node_attachment(node, attachment);
        }
    }
    let worldline_id = WorldlineId::from_bytes(hash_bytes(SESSION_DOMAIN, session_key.as_bytes()));
    let head = WriterHeadKey {
        worldline_id,
        head_id: make_head_id(HEAD_LABEL),
    };
    let mut runtime = WorldlineRuntime::new();
    runtime
        .register_worldline(
            worldline_id,
            WorldlineState::from_root_store(store, root).map_err(echo("worldline state"))?,
        )
        .map_err(echo("worldline"))?;
    runtime
        .register_writer_head(WriterHead::with_routing(
            head,
            PlaybackMode::Play,
            InboxPolicy::AcceptAll,
            None,
            true,
        ))
        .map_err(echo("writer head"))?;
    let mut engine_store = GraphStore::default();
    engine_store.insert_node(
        root,
        NodeRecord {
            ty: make_type_id(ENGINE_ROOT_LABEL),
        },
    );
    let engine = EngineBuilder::new(engine_store, root)
        .scheduler(SchedulerKind::Radix)
        .workers(1)
        .build();
    let mut host = TrustedRuntimeHost::new(runtime, engine).map_err(echo("host"))?;
    host.enable_runtime_wal(TrustedRuntimeWalConfig::filesystem(wal))
        .map_err(echo("runtime WAL"))?;
    Ok((host, head, nodes))
}
