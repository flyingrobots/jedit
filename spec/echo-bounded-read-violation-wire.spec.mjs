import assert from 'node:assert/strict';
import test from 'node:test';

import { WireBoundedReadSettledSchema } from '../dist/adapters/echo-bounded-read-wire.js';

const HEX = '0'.repeat(64);
const settled = (violation) => ({
  kind: 'bounded-read-settled',
  requestId: 1,
  results: [{ submissionId: HEX, posture: 'violated', violation }],
});
const accepts = (violation) => WireBoundedReadSettledSchema.safeParse(settled(violation)).success;
const BOUND_CODE = 'charge-exceeds-bound';

test('charge-exceeds-bound needs a bound below its charge', () => {
  assert.equal(accepts({ code: BOUND_CODE, capability: null, charge: 8, bound: 7 }), true);
  assert.equal(accepts({ code: BOUND_CODE, capability: null, charge: 8 }), false, 'missing bound');
  assert.equal(accepts({ code: BOUND_CODE, capability: null, charge: 7, bound: 7 }), false, 'charge equals bound');
  assert.equal(accepts({ code: BOUND_CODE, capability: null, charge: 6, bound: 7 }), false, 'charge below bound');
});

test('the numbers are non-negative safe integers', () => {
  const unsafe = Number.MAX_SAFE_INTEGER + 1;
  assert.equal(accepts({ code: BOUND_CODE, capability: null, charge: unsafe, bound: 7 }), false);
  assert.equal(accepts({ code: BOUND_CODE, capability: null, charge: 8, bound: -1 }), false);
  assert.equal(accepts({ code: BOUND_CODE, capability: null, charge: 8, bound: 7.5 }), false);
  assert.equal(accepts({ code: BOUND_CODE, capability: null, charge: Number.MAX_SAFE_INTEGER, bound: 0 }), true);
});

test('no other violation carries a bound', () => {
  assert.equal(accepts({ code: 'capability-not-granted', capability: 'read-atoms', charge: 0 }), true);
  assert.equal(accepts({ code: 'capability-not-granted', capability: 'read-atoms', charge: 0, bound: 0 }), false);
  assert.equal(accepts({ code: 'other-violation', capability: null, charge: 0, bound: 1 }), false);
});
