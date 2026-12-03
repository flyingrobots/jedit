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

// Witness locality (#434 external review). A nonempty equal-length one-byte
// replacement is the path that used to rebuild the whole document. The seek
// counts every node visit, repeats of one id included, apart from the
// schedule walk. Content outside [start, end) is never traversed: on a
// perfect rope of 2^d leaves the seek visits one root-to-leaf path, d + 1
// nodes, whatever the size.
async function largeRope(leaves) {
  const { Basis, BufferSpec, BranchSpec, HeadSpec, LeafSpec, NodeOverrides } =
    await import('../../../tests/support/replace-range-schema-2/fixture-basis.mts');
  const { nodeTypeId, edgeTypeId, WARP_ID } = await import('../../../tests/support/replace-range-schema-2/schema-2-facts.mts');
  const hex = (b) => Buffer.from(b).toString('hex');
  const LEAF = 4096;
  const tree = (bytes) => bytes.length <= LEAF ? new LeafSpec(bytes, new NodeOverrides({}))
    : new BranchSpec(tree(bytes.subarray(0, bytes.length / 2)), tree(bytes.subarray(bytes.length / 2)), new NodeOverrides({}));
  const text = new Uint8Array(leaves * LEAF).fill(0x61);
  const basis = new Basis([new BufferSpec('doc', new HeadSpec(tree(text), new NodeOverrides({})), {})]);
  const graph = { warpId: hex(WARP_ID),
    nodes: [...basis.graph.nodes.values()].map((n) => ({ id: hex(n.id), nodeType: hex(n.nodeType), atomType: hex(n.atomType), atomHex: hex(n.atom) })),
    edges: [...basis.graph.edges.values()].map((e) => ({ id: hex(e.id), from: hex(e.from), to: hex(e.to), edgeType: hex(e.edgeType) })) };
  const ids = { leaf: hex(nodeTypeId('Leaf')), branch: hex(nodeTypeId('Branch')), root: hex(edgeTypeId('root')),
    left: hex(edgeTypeId('left')), right: hex(edgeTypeId('right')) };
  return { graph, ids, head: hex(basis.buffers.get('doc').canonicalHead), size: text.length };
}

async function seekVisits({ graph, ids, head }, at) {
  const { editSchedule } = await import('../../../tests/support/replace-range-schema-2/edit-schedule.mts');
  const stats = { witnessNodes: 0 };
  const schedule = editSchedule(graph, ids, { basisHeadId: head, startByte: String(at), endByte: String(at + 1),
    replacementHex: '21' }, { stats });
  return { visits: stats.witnessNodes, witness: schedule.witness };
}

test('witness discovery visits one root-to-leaf path at every rope size (#434 external review)', async () => {
  for (const depth of [4, 6, 8, 10]) {
    const rope = await largeRope(2 ** depth);
    for (const at of [0, rope.size / 2 + 5, rope.size - 1]) {
      const { visits, witness } = await seekVisits(rope, at);
      assert.deepEqual(witness, { given: true, offset: BigInt(at) });
      assert.equal(visits, depth + 1, `2^${depth} leaves, offset ${at}: ${visits} visits`);
    }
  }
});

test('witness discovery counts each occurrence of a repeated subtree (#434 external review)', async () => {
  // The root's right edge names its left child: both halves are one subtree,
  // so a seek into the right half walks that subtree's second occurrence.
  const rope = await largeRope(2 ** 8);
  const rootEdge = rope.graph.edges.find((e) => e.from === rope.head && e.edgeType === rope.ids.root);
  const out = (edgeType) => rope.graph.edges.find((e) => e.from === rootEdge.to && e.edgeType === edgeType);
  out(rope.ids.right).to = out(rope.ids.left).to;
  const { visits, witness } = await seekVisits(rope, rope.size / 2 + 7);
  assert.deepEqual(witness, { given: true, offset: BigInt(rope.size / 2 + 7) });
  assert.equal(visits, 9);
});

test('the committed deep-rope vectors match the reference builder (#440)', async () => {
  const { DEEP_VECTORS, deepVectors, renderDeep } = await import('./edit-schedule-deep-vectors.mjs');
  assert.equal(readFileSync(DEEP_VECTORS, 'utf8'), renderDeep(await deepVectors()));
});
