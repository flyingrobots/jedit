// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// The rewriter's calculation record, read strictly: the mutation run and its
// calibration act only on a record this function returns, so a missing or
// malformed marker is a hard failure and never a number.

import assert from "node:assert/strict";

export const CALCULATED_MARKER = "W9_LOW_U_CALCULATED_BOUND";

/** Returns the calculated bound of the one well-formed marker line in `output`. */
export function parseCalculatedBound(output) {
  const lines = output.split("\n").filter((line) => line.startsWith(CALCULATED_MARKER));
  assert.equal(lines.length, 1, `the rewriter must print exactly one ${CALCULATED_MARKER} line`);
  const match = new RegExp(`^${CALCULATED_MARKER} (0|[1-9][0-9]*)$`, "u").exec(lines[0]);
  assert.ok(match, `malformed ${CALCULATED_MARKER} line: ${lines[0]}`);
  const units = Number(match[1]);
  assert.ok(Number.isSafeInteger(units), `${CALCULATED_MARKER} is not a safe integer`);
  return units;
}
