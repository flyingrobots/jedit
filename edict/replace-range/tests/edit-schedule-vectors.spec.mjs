// The committed edit-schedule vectors are exactly what the reference TS
// builder writes today (jedit#432 R5). Jim's Rust builder is held to the same
// file by native/jedit-echo-host/tests/replace_range_edit_schedule.rs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { render, scheduleVectors, VECTORS } from './edit-schedule-vectors.mjs';

test('the committed edit-schedule vectors match the reference builder', () => {
  const vectors = scheduleVectors();
  assert.ok(vectors.length >= 64, `expected every fixture case, got ${vectors.length}`);
  assert.equal(readFileSync(VECTORS, 'utf8'), render(vectors));
});

test('a self-referencing branch keeps the witness walk bounded (#434 F-1)', async () => {
  const { editSchedule } = await import('../../../tests/support/replace-range-schema-2/edit-schedule.mts');
  const h = (n) => n.toString(16).padStart(2, '0').repeat(32);
  const ids = { leaf: h(1), branch: h(2), root: h(3), left: h(4), right: h(5) };
  const graph = { warpId: h(9), nodes: [{ id: h(7), nodeType: ids.branch, atomType: h(0), atomHex: '' }],
    edges: [{ id: h(10), from: h(6), to: h(7), edgeType: ids.root }, { id: h(11), from: h(7), to: h(7), edgeType: ids.left },
      { id: h(12), from: h(7), to: h(7), edgeType: ids.right }] };
  const schedule = editSchedule(graph, ids, { basisHeadId: h(6), startByte: '0', endByte: '1', replacementHex: '78' });
  assert.equal(schedule.witness.given, false);
});

test('witness discovery visits only the nodes over the edited range (#434 external review)', async () => {
  const { editSchedule } = await import('../../../tests/support/replace-range-schema-2/edit-schedule.mts');
  const { Basis, BufferSpec, BranchSpec, HeadSpec, LeafSpec, NodeOverrides } =
    await import('../../../tests/support/replace-range-schema-2/fixture-basis.mts');
  const { nodeTypeId, edgeTypeId, WARP_ID } = await import('../../../tests/support/replace-range-schema-2/schema-2-facts.mts');
  const hex = (b) => Buffer.from(b).toString('hex');
  const LEAF = 4096;
  const tree = (bytes) => bytes.length <= LEAF ? new LeafSpec(bytes, new NodeOverrides({}))
    : new BranchSpec(tree(bytes.subarray(0, Math.floor(Math.ceil(bytes.length / LEAF) / 2) * LEAF)),
      tree(bytes.subarray(Math.floor(Math.ceil(bytes.length / LEAF) / 2) * LEAF)), new NodeOverrides({}));
  const size = 4 << 20;
  const text = new Uint8Array(size).fill(0x61);
  const basis = new Basis([new BufferSpec('doc', new HeadSpec(tree(text), new NodeOverrides({})), {})]);
  const buf = basis.buffers.get('doc');
  const graph = { warpId: hex(WARP_ID),
    nodes: [...basis.graph.nodes.values()].map((n) => ({ id: hex(n.id), nodeType: hex(n.nodeType), atomType: hex(n.atomType), atomHex: hex(n.atom) })),
    edges: [...basis.graph.edges.values()].map((e) => ({ id: hex(e.id), from: hex(e.from), to: hex(e.to), edgeType: hex(e.edgeType) })) };
  const ids = { leaf: hex(nodeTypeId('Leaf')), branch: hex(nodeTypeId('Branch')), root: hex(edgeTypeId('root')),
    left: hex(edgeTypeId('left')), right: hex(edgeTypeId('right')) };
  const stats = { witnessNodes: 0 };
  const at = size / 2 + 5;
  const schedule = editSchedule(graph, ids, { basisHeadId: hex(buf.canonicalHead), startByte: String(at),
    endByte: String(at + 1), replacementHex: '21' }, { stats });
  assert.equal(schedule.witness.offset, BigInt(at));
  // 1,024 leaves, depth 10: a local seek visits one root-to-leaf path.
  assert.ok(stats.witnessNodes <= 2 * 11, `witness walk visited ${stats.witnessNodes} nodes`);
});
