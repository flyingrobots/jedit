// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// The W9 cases: successes, language failures, violations, stale reads and aperture stops, each asserted against the specification's vectors.
// Jim's bounded read through Jim's product host (see README.md, "Through
// Jim's product host"): the Jim part of Ambyte witness W9. The low-U
// violation is the mutation run of flyingrobots/echo#1085 option 3
// (bounded-read-host-low-u.spec.mjs): it runs a scratch copy of Echo, never
// the main build, from low-u/mutation.sh.

import assert from "node:assert/strict";
import test from "node:test";

import {
  ECHO_PACKAGE_SHA256,
  NODE_A,
  NODE_ABSENT,
  NODE_OUTSIDE,
  DOCUMENT,
  OTHER,
  ALPHA,
  M,
  U,
  VECTORS,
  atom,
  fact,
  node,
  read,
  packageBytes,
  withHost,
  openSession,
  settle,
  single,
  assertObservation,
  emit,
} from "./bounded-read-host-support.mjs";

test("five-byte read commits with charge 13 and vector T1, and a restarted host finds the same commit and observation", async () => {
  await withHost(async ({ open }) => {
    const facts = [fact(NODE_A, atom(DOCUMENT, ALPHA))];
    const first = open();
    await openSession(first, "five", facts);
    const [result] = await settle(first, "five", [read(NODE_A, ALPHA)]);
    assert.equal(result.posture, "committed");
    assert.match(result.commitId, /^[0-9a-f]{64}$/u);
    assertObservation(result, {
      digest: VECTORS.T1,
      charge: 13,
      outcome: { kind: "value", bytesHex: ALPHA },
      reads: [["atom", NODE_A]],
    });
    emit("five_byte_read", result);
    await first.close();

    // A fresh host process over the same filesystem WAL.
    const second = open();
    await openSession(second, "five", facts);
    const recovered = await second.boundedReadOutcome({ sessionKey: "five", submissionId: result.submissionId });
    assert.equal(recovered.kind, "bounded-read-settled", JSON.stringify(recovered));
    assert.deepEqual(recovered.results, [result], "the same commit and the same observation");
    emit("five_byte_read_reopened", recovered.results[0]);
  });
});

test("empty read commits with charge 8 and vector T2", async () => {
  const result = await single([fact(NODE_A, atom(DOCUMENT, ""))], read(NODE_A, ""));
  assert.equal(result.posture, "committed");
  assertObservation(result, {
    digest: VECTORS.T2,
    charge: 8,
    outcome: { kind: "value", bytesHex: "" },
    reads: [["atom", NODE_A]],
  });
  emit("empty_read", result);
});

test("missing slot fails with charge 5 and vector T3", async () => {
  const result = await single([fact(NODE_ABSENT, { kind: "absent" })], read(NODE_ABSENT, ALPHA));
  assert.equal(result.posture, "failed");
  assert.equal(result.commitId, undefined);
  assertObservation(result, {
    digest: VECTORS.T3,
    charge: 5,
    outcome: { kind: "failure", code: "missing" },
    reads: [["atom-absent", NODE_ABSENT]],
  });
  emit("missing_slot", result);
});

for (const [name, attachment] of [
  ["an atom of another type", atom(OTHER, ALPHA)],
  ["a non-atom attachment", { kind: "descend" }],
]) {
  test(`${name} fails wrong_type with charge 5 and vector T4`, async () => {
    const result = await single([fact(NODE_A, attachment)], read(NODE_A, ALPHA));
    assert.equal(result.posture, "failed");
    assertObservation(result, {
      digest: VECTORS.T4,
      charge: 5,
      outcome: { kind: "failure", code: "wrong-type" },
      reads: [["atom", NODE_A]],
    });
    emit(name === "an atom of another type" ? "wrong_type_atom" : "wrong_type_non_atom", result);
  });
}

test("an atom one byte longer than M fails too_large with charge 5 and vector T5", async () => {
  const oversized = "61".repeat(M + 1);
  const result = await single([fact(NODE_A, atom(DOCUMENT, oversized))], read(NODE_A, ALPHA));
  assert.equal(result.posture, "failed");
  assertObservation(result, {
    digest: VECTORS.T5,
    charge: 5,
    outcome: { kind: "failure", code: "too-large" },
    reads: [["atom", NODE_A]],
  });
  emit("too_large", result);
});

test("B = U commits and B = U - 1 gives SemanticBudgetExceeded with no outcome or commit", async () => {
  const facts = [fact(NODE_A, atom(DOCUMENT, ALPHA))];
  const admitted = await single(facts, read(NODE_A, ALPHA, { budget: U }));
  assert.equal(admitted.posture, "committed");
  assertObservation(admitted, {
    digest: VECTORS.T1,
    charge: 13,
    outcome: { kind: "value", bytesHex: ALPHA },
    reads: [["atom", NODE_A]],
  });
  emit("admits_at_b_equal_u", admitted);
  const refused = await single(facts, read(NODE_A, ALPHA, { budget: U - 1 }));
  assert.equal(refused.posture, "admission-obstructed");
  assert.equal(refused.obstruction, "SemanticBudgetExceeded");
  assert.equal(refused.observation, undefined);
  assert.equal(refused.commitId, undefined);
  emit("refuses_at_b_below_u", refused);
});

test("a read without ReadAtoms is CapabilityNotGranted with charge 0 and no commit", async () => {
  const result = await single([fact(NODE_A, atom(DOCUMENT, ALPHA))], read(NODE_A, ALPHA), { readAtoms: false });
  assert.equal(result.posture, "violated");
  assert.deepEqual(result.violation, { code: "capability-not-granted", capability: "read-atoms", charge: 0 });
  assert.equal(result.observation, undefined, "a violation has no observation");
  assert.equal(result.commitId, undefined);
  emit("capability_violation", result);
});

test("a read on the old basis is RefusedStale beside a fresh peer that commits", async () => {
  await withHost(async ({ open }) => {
    const host = open();
    await openSession(host, "stale", [fact(NODE_A, atom(DOCUMENT, ALPHA))]);
    const [first] = await settle(host, "stale", [read(NODE_A, ALPHA)]);
    assert.equal(first.posture, "committed");
    const [stale, fresh, staleOutside] = await settle(host, "stale", [
      read(NODE_A, ALPHA, { basis: "opening", budget: U + 1 }),
      read(NODE_A, ALPHA, { basis: "current" }),
      read(NODE_A, ALPHA, { basis: "opening", budget: U + 2, aperture: [node(NODE_OUTSIDE)] }),
    ]);
    assert.equal(fresh.posture, "committed", "the fresh peer commits in the same tick");
    assertObservation(fresh, {
      digest: VECTORS.T1,
      charge: 13,
      outcome: { kind: "value", bytesHex: ALPHA },
      reads: [["atom", NODE_A]],
    });
    assert.notEqual(fresh.commitId, first.commitId);
    for (const refused of [stale, staleOutside]) {
      assert.equal(refused.posture, "refused-stale");
      assert.equal(refused.observation, undefined, "a stale read has no observation");
      assert.equal(refused.decidedByCommitId, fresh.commitId, "decided under the fresh peer's commit");
      assert.match(refused.evaluationBasisId, /^[0-9a-f]{64}$/u);
    }
    assert.equal(stale.evaluationBasisId, staleOutside.evaluationBasisId, "both name the submitted old basis");
    emit("stale_refused", stale);
    emit("stale_peer_commits", fresh);
  });
});

test("a read outside the authorized aperture stops as ReadOutsideAperture with no observation or commit", async () => {
  const result = await single(
    [fact(NODE_A, atom(DOCUMENT, ALPHA))],
    read(NODE_A, ALPHA, { aperture: [node(NODE_OUTSIDE)] }),
    { authorizedNodes: [node(NODE_OUTSIDE)] },
  );
  assert.equal(result.posture, "read-outside-aperture");
  assert.deepEqual(result.stoppedAt, node(NODE_A), "the address the read was about to take");
  assert.equal(result.observation, undefined);
  assert.equal(result.commitId, undefined);
  emit("read_outside_aperture", result);
});

test("a package other than the pinned one is refused before installation", async () => {
  await withHost(async ({ open }) => {
    const bytes = await packageBytes();
    bytes[bytes.length - 1] ^= 1;
    const refused = await open().openBoundedRead({
      sessionKey: "changed",
      packageHex: bytes.toString("hex"),
      packageSha256: ECHO_PACKAGE_SHA256,
      facts: [fact(NODE_A, atom(DOCUMENT, ALPHA))],
      readAtoms: true,
      authorizedNodes: null,
    });
    assert.equal(refused.kind, "obstructed");
    assert.equal(refused.code, "invalid-request");
  });
});
