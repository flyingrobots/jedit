// The committed edit-schedule vectors are exactly what the reference TS
// builder writes today (jedit#432 R5). Jim's Rust builder is held to the same
// file by native/jedit-echo-host/tests/replace_range_edit_schedule.rs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { render, scheduleVectors, VECTORS } from './edit-schedule-vectors.mjs';

test('the committed edit-schedule vectors match the reference builder', () => {
  const vectors = scheduleVectors();
  assert.ok(vectors.length >= 63, `expected every fixture case, got ${vectors.length}`);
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
