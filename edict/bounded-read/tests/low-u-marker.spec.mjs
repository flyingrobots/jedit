// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

import assert from "node:assert/strict";
import test from "node:test";

import { parseCalculatedBound } from "./low-u-marker.mjs";

test("a well-formed marker is read", () => {
  assert.equal(parseCalculatedBound("noise\nW9_LOW_U_CALCULATED_BOUND 1048584\n"), 1_048_584);
});

test("a missing, repeated or malformed marker is a hard failure", () => {
  for (const output of [
    "",
    "no marker here\n",
    "W9_LOW_U_CALCULATED_BOUND\n",
    "W9_LOW_U_CALCULATED_BOUND abc\n",
    "W9_LOW_U_CALCULATED_BOUND 01\n",
    "W9_LOW_U_CALCULATED_BOUND -1\n",
    "W9_LOW_U_CALCULATED_BOUND 1048584 extra\n",
    "W9_LOW_U_CALCULATED_BOUND 9007199254740993\n",
    "W9_LOW_U_CALCULATED_BOUND 1\nW9_LOW_U_CALCULATED_BOUND 1\n",
  ]) {
    assert.throws(() => parseCalculatedBound(output), assert.AssertionError, JSON.stringify(output));
  }
});
