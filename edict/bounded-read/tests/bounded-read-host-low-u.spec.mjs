// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// MUTATION RUN, not conformance (flyingrobots/echo#1085, option 3): W9's
// low-U violation through Jim's product host and the editor's TypeScript
// adapter. Run only by low-u-mutation.mjs, against a host built from a scratch
// copy of Echo whose shared bound calculation prices no guard, and a package
// the mutated calculation produced from Jim's own source (low-u/package). It
// is not in the ordinary host specs and fails outside mutation mode.
//
// The oracle's violation for this plan, at n = M, is
// ChargeExceedsBound { charge: M + 8 = 1,048,584, bound: M + 7 = 1,048,583 }
// (Echo's w9_typed_read_conformance low_u_violation). Environment:
// JEDIT_W9_LOW_U_PACKAGE (the rewritten package), JEDIT_W9_LOW_U_BOUND (the
// bound the mutated calculation gave), JEDIT_BOUNDED_READ_DIST and
// JEDIT_ECHO_HOST_BIN.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  DOCUMENT,
  ECHO_PACKAGE_SHA256,
  M,
  NODE_A,
  U,
  atom,
  fact,
  read,
  settle,
  withHost,
} from "./bounded-read-host-support.mjs";

const MARKER = "JEDIT_W9_LOW_U_MUTATION_OK";
const ORACLE_CHARGE = M + 8;
const ORACLE_BOUND = M + 7;
const FILLER_BYTE = "61";
const INPUT_HEX = Buffer.from("hello").toString("hex");

test("the mutated calculation gives M + 7, and the package it produced installs", async () => {
  assert.equal(
    Number(process.env.JEDIT_W9_LOW_U_BOUND),
    ORACLE_BOUND,
    "mutation mode, but the calculated bound is not the mutated M + 7: the guard's price is intact",
  );
  assert.equal(ORACLE_BOUND, U - 1);
  const bytes = await readFile(process.env.JEDIT_W9_LOW_U_PACKAGE);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  assert.notEqual(sha256, ECHO_PACKAGE_SHA256, "the rewritten package is not the unmutated one");
  await withHost(async ({ open }) => {
    const host = open();
    const opened = await host.openBoundedRead({
      sessionKey: "low-u",
      packageHex: bytes.toString("hex"),
      packageSha256: sha256,
      facts: [fact(NODE_A, atom(DOCUMENT, FILLER_BYTE.repeat(M)))],
      readAtoms: true,
      authorizedNodes: null,
    });
    assert.equal(opened.kind, "bounded-read-opened", JSON.stringify(opened));
    const [result] = await settle(host, "low-u", [read(NODE_A, INPUT_HEX, { budget: ORACLE_BOUND })]);
    assert.equal(result.posture, "violated", JSON.stringify(result));
    assert.deepEqual(
      result.violation,
      { code: "charge-exceeds-bound", capability: null, charge: ORACLE_CHARGE, bound: ORACLE_BOUND },
      "Echo's violation equals the oracle's",
    );
    assert.equal(result.observation, undefined, "a violation has no reads and no observation");
    assert.equal(result.commitId, undefined, "a violation has no proposal and no commit");
    process.stdout.write(
      `${MARKER} posture=${result.posture} violation=${result.violation.code} charge=${result.violation.charge} bound=${result.violation.bound}\n`,
    );
  });
});
