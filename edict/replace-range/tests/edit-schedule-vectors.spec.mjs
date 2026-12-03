// The committed edit-schedule vectors are exactly what the reference TS
// builder writes today (jedit#432 R5). Jim's Rust builder is held to the same
// file by native/jedit-echo-host/tests/replace_range_edit_schedule.rs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { render, scheduleVectors, VECTORS } from './edit-schedule-vectors.mjs';

test('the committed edit-schedule vectors match the reference builder', () => {
  const vectors = scheduleVectors();
  assert.ok(vectors.length >= 62, `expected every fixture case, got ${vectors.length}`);
  assert.equal(readFileSync(VECTORS, 'utf8'), render(vectors));
});
