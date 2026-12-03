// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// Recovery and pending work: obstructed reads, a reopened session, recovered backlog and unknown ids.
// Jim's bounded read through Jim's product host (see README.md, "Through
// Jim's product host"): the Jim part of Ambyte witness W9. The low-U
// violation is the mutation run of flyingrobots/echo#1085 option 3
// (bounded-read-host-low-u.spec.mjs): it runs a scratch copy of Echo, never
// the main build, from low-u/mutation.sh.

import assert from "node:assert/strict";
import test from "node:test";

import {
  NODE_A,
  ALPHA,
  U,
  read,
  withHost,
  openSession,
  settle,
  FACTS,
} from "./bounded-read-host-support.mjs";

test("pending work is explicit: an obstructed read stays pending, a tick reports it again, and a reopened host reports it unsettled until a tick", async () => {
  await withHost(async ({ open }) => {
    const first = open();
    await openSession(first, "pending", FACTS);
    const [under] = await settle(first, "pending", [read(NODE_A, ALPHA, { budget: U - 1 })]);
    assert.equal(under.posture, "admission-obstructed");
    const again = await first.tickBoundedRead({ sessionKey: "pending" });
    assert.equal(again.kind, "bounded-read-settled");
    assert.deepEqual(again.results, [under], "the tick re-evaluates the pending read");
    await first.close();

    // The obstruction is transient: Echo restores undecided work as pending.
    const second = open();
    await openSession(second, "pending", FACTS);
    const recovered = await second.boundedReadOutcome({ sessionKey: "pending", submissionId: under.submissionId });
    assert.equal(recovered.results[0].posture, "unsettled");
    const retried = await second.tickBoundedRead({ sessionKey: "pending" });
    assert.deepEqual(retried.results, [under], "a tick after reopen publishes the obstruction again");
  });
});

test("after a reopen the host's pending set is Echo's recovered work: a tick advances it and the 64-read bound counts it", async () => {
  await withHost(async ({ open }) => {
    const first = open();
    await openSession(first, "backlog", FACTS);
    const under = Array.from({ length: 64 }, (_, index) => read(NODE_A, ALPHA, { budget: index + 1 }));
    const submitted = await settle(first, "backlog", under);
    assert.ok(submitted.every((result) => result.posture === "admission-obstructed"));
    await first.close();

    const second = open();
    await openSession(second, "backlog", FACTS);
    const refused = await second.submitBoundedReads({ sessionKey: "backlog", reads: [read(NODE_A, ALPHA)] });
    assert.equal(refused.kind, "obstructed", "recovered work fills the window");
    assert.equal(refused.code, "invalid-request");
    const ticked = await second.tickBoundedRead({ sessionKey: "backlog" });
    assert.equal(ticked.results.length, 64, "a tick with no earlier lookup advances the recovered work");
    assert.ok(ticked.results.every((result) => result.posture === "admission-obstructed"));
  });
});

test("an id the host never accepted is unknown-submission and never enters the pending set", async () => {
  await withHost(async ({ open }) => {
    const host = open();
    await openSession(host, "unknown", FACTS);
    for (let index = 0; index < 70; index += 1) {
      const answered = await host.boundedReadOutcome({
        sessionKey: "unknown",
        submissionId: index.toString(16).padStart(64, "0"),
      });
      assert.equal(answered.kind, "bounded-read-settled");
      assert.equal(answered.results[0].posture, "unknown-submission");
    }
    assert.deepEqual((await host.tickBoundedRead({ sessionKey: "unknown" })).results, []);
    const [ok] = await settle(host, "unknown", [read(NODE_A, ALPHA)]);
    assert.equal(ok.posture, "committed", "a fresh session is not filled by lookups");
    const again = await host.boundedReadOutcome({ sessionKey: "unknown", submissionId: ok.submissionId });
    assert.equal(again.results[0].posture, "committed", "terminal lookups stay available");
  });
});

