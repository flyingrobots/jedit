// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// Jim's bounded read through Jim's own product host: the editor's process
// boundary (the JSON-lines protocol of `native/jedit-echo-host`, spoken by the
// TypeScript adapter) installs the package Jim compiled from its own source,
// submits reads, ticks Echo and returns each outcome and Ambyte observation.
//
// This is the Jim part of Ambyte witness W9 (flyingrobots/echo#1056). Every W9
// case that is not a labelled mutation runs here and is asserted against the
// specification's vectors (Appendix A.1, Table 15) and the tariff
// `ambyte-tariff/2`, never against values produced by the code under test.
// The low-U violation is the mutation run of flyingrobots/echo#1085 option 3:
// it patches Echo, which Jim never does, and runs in Echo's CI only.
//
// Environment, set by package-chain.mjs: JEDIT_BOUNDED_READ_PACKAGE (the
// package the chain compiled and verified), JEDIT_ECHO_HOST_BIN (the host
// binary) and JEDIT_BOUNDED_READ_DIST (the compiled TypeScript adapter).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const { createEchoBoundedReadHostProcess } = await import(
  pathToFileURL(path.join(process.env.JEDIT_BOUNDED_READ_DIST, "adapters", "echo-text-contract-host-process.js")).href
);

const ECHO_PACKAGE_SHA256 = "a38f1b6694a577d71ce7ff89903a8a014fd8670ab2367bc1f75b93a4d72c0e84";
const MARKER = "JEDIT_BOUNDED_READ_HOST_OK";

// Table 15: a = (01^32, 02^32, 03^32), a' = (01^32, 09^32, 03^32).
const hexOf = (byte) => byte.repeat(32);
const WARP = hexOf("01");
const NODE_A = hexOf("02");
const NODE_ABSENT = hexOf("09");
const NODE_OUTSIDE = hexOf("0a");
const DOCUMENT = hexOf("03");
const OTHER = hexOf("04");
const ALPHA = Buffer.from("alpha").toString("hex");

// Section 7.3 and Table 6b under ambyte-tariff/2: U = (5 + M) + 2 + 1.
const M = 1_048_576;
const U = 5 + M + 2 + 1;
assert.equal(U, 1_048_584);

const VECTORS = Object.freeze({
  T1: "af572794ee2d1c1449a4e7f16b250908e31a34ec8e88c6eebbacf80c8220bbde",
  T2: "75ce83c8d7d8892c0cdbb0062a1a7a99c535ca4960592153d3bf8b1b4fd5c5f6",
  T3: "6332d4636c7ae7954d0598bbb285f3641cbda33b161432a12df08a05ec2c71ba",
  T4: "ac77d5da3aab10d74f877d7386342378" + "3283eb2a40be6198a556435329b84519",
  T5: "0179bf4a86cbf8c15323d641aa07dd43" + "d39a2071f85d0149cff38c78eeb9f5ca",
});

const atom = (typeId, bytesHex) => ({ kind: "atom", typeId, bytesHex });
const fact = (nodeId, attachment) => ({ warpId: WARP, nodeId, attachment });
const node = (nodeId) => ({ warpId: WARP, nodeId });
const read = (nodeId, expectedHex, extra = {}) => ({
  address: { warpId: WARP, nodeId, typeId: DOCUMENT },
  expectedHex,
  budget: U,
  aperture: [node(nodeId)],
  basis: "current",
  ...extra,
});

async function packageBytes() {
  const bytes = await readFile(process.env.JEDIT_BOUNDED_READ_PACKAGE);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), ECHO_PACKAGE_SHA256);
  return bytes;
}

/** The editor's boundary: the host process and its adapter, on a WAL directory. */
function connect(walDirectory) {
  return createEchoBoundedReadHostProcess({
    binaryPath: process.env.JEDIT_ECHO_HOST_BIN,
    walDirectory,
  });
}

async function withHost(body) {
  const wal = await mkdtemp(path.join(os.tmpdir(), "jedit-bounded-read-wal-"));
  const hosts = [];
  const open = () => {
    const host = connect(wal);
    hosts.push(host);
    return host;
  };
  try {
    return await body({ open, wal });
  } finally {
    await Promise.all(hosts.map((host) => host.close()));
    await rm(wal, { recursive: true, force: true });
  }
}

async function openSession(host, sessionKey, facts, grant = {}) {
  const bytes = await packageBytes();
  const opened = await host.openBoundedRead({
    sessionKey,
    packageHex: bytes.toString("hex"),
    packageSha256: ECHO_PACKAGE_SHA256,
    facts,
    readAtoms: true,
    authorizedNodes: null,
    ...grant,
  });
  assert.equal(opened.kind, "bounded-read-opened", JSON.stringify(opened));
  return opened;
}

async function settle(host, sessionKey, reads) {
  const settled = await host.submitBoundedReads({ sessionKey, reads });
  assert.equal(settled.kind, "bounded-read-settled", JSON.stringify(settled));
  assert.equal(settled.results.length, reads.length);
  return settled.results;
}

async function single(facts, spec, grant) {
  return withHost(async ({ open }) => {
    const host = open();
    await openSession(host, "case", facts, grant);
    const [result] = await settle(host, "case", [spec]);
    return result;
  });
}

function assertObservation(result, { digest, charge, outcome, reads }) {
  const observation = result.observation;
  assert.ok(observation, "an observation");
  assert.equal(observation.digest, digest, "the specification's vector");
  assert.equal(observation.charge, charge);
  assert.equal(createHash("sha256").update(Buffer.from(observation.canonicalHex, "hex")).digest("hex"), digest);
  assert.deepEqual(observation.outcome, outcome);
  assert.deepEqual(
    observation.reads,
    reads.map(([kind, nodeId]) => ({ kind, warpId: WARP, nodeId, typeId: DOCUMENT })),
  );
  assert.ok(charge <= U, "C <= U <= B");
}

const emit = (name, result) => {
  const { digest, charge } = result.observation ?? { digest: "none", charge: result.violation?.charge ?? 0 };
  process.stdout.write(`${MARKER} ${name} posture=${result.posture} observation=${digest} charge=${charge}\n`);
};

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

const FACTS = [fact(NODE_A, atom(DOCUMENT, ALPHA))];
const openRequest = async (sessionKey, extra = {}) => ({
  sessionKey,
  packageHex: (await packageBytes()).toString("hex"),
  packageSha256: ECHO_PACKAGE_SHA256,
  facts: FACTS,
  readAtoms: true,
  authorizedNodes: null,
  ...extra,
});

test("a batch with one malformed read writes nothing: no hidden read can be ticked later", async () => {
  await withHost(async ({ open }) => {
    const host = open();
    await openSession(host, "batch", FACTS);
    const refused = await host.submitBoundedReads({
      sessionKey: "batch",
      reads: [read(NODE_A, ALPHA), read(NODE_A, "zz", { budget: U + 1 })],
    });
    assert.equal(refused.kind, "obstructed");
    assert.equal(refused.code, "invalid-request");
    // Nothing is pending and a tick commits nothing.
    const ticked = await host.tickBoundedRead({ sessionKey: "batch" });
    assert.deepEqual(ticked, { kind: "bounded-read-settled", results: [] });
    // A read on the opening basis is not stale, so the first read was never written.
    const [probe] = await settle(host, "batch", [read(NODE_A, ALPHA, { basis: "opening", budget: U + 2 })]);
    assert.equal(probe.posture, "committed");
  });
});

test("a request beyond Echo's 64-read admission window is refused whole; 64 distinct reads settle together in one tick", async () => {
  await withHost(async ({ open }) => {
    const host = open();
    await openSession(host, "window", FACTS);
    const reads = (count) => Array.from({ length: count }, (_, index) => read(NODE_A, ALPHA, { budget: U + index }));
    const refused = await host.submitBoundedReads({ sessionKey: "window", reads: reads(65) });
    assert.equal(refused.kind, "obstructed");
    assert.equal(refused.code, "invalid-request");
    const results = await settle(host, "window", reads(64));
    assert.equal(results.filter((result) => result.posture === "unsettled").length, 0);
    assert.equal(results.filter((result) => result.posture === "committed").length, 64, "reads commit together in one tick");
  });
});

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

test("a bad session key is a correlated invalid-request before any WAL is opened, and the adapter keeps working", async () => {
  await withHost(async ({ open, wal }) => {
    const host = open();
    for (const sessionKey of ["", "has space", "slash/key", "x".repeat(65), "ünï"]) {
      const refused = await host.openBoundedRead(await openRequest(sessionKey));
      assert.equal(refused.kind, "obstructed", sessionKey);
      assert.equal(refused.code, "invalid-request", sessionKey);
    }
    const files = await readdir(wal).catch(() => []);
    assert.ok(!files.includes("bounded-read"), "no session WAL was opened");
    await openSession(host, "Good_key-1.0", FACTS);
  });
});

test("session, fact and package bounds are host ceilings, and close frees a session", async () => {
  await withHost(async ({ open }) => {
    const host = open();
    for (let index = 0; index < 8; index += 1) {
      await openSession(host, `s${index}`, FACTS);
    }
    const ninth = await host.openBoundedRead(await openRequest("s8"));
    assert.equal(ninth.kind, "obstructed");
    assert.equal(ninth.code, "invalid-request");
    const closed = await host.closeBoundedRead({ sessionKey: "s0" });
    assert.deepEqual(closed, { kind: "bounded-read-closed", sessionKey: "s0" });
    await openSession(host, "s8", FACTS);
    const manyFacts = Array.from({ length: 65 }, (_, index) => fact(index.toString(16).padStart(64, "0"), { kind: "absent" }));
    assert.equal((await host.openBoundedRead(await openRequest("many", { facts: manyFacts }))).code, "invalid-request");
    const bigPackage = await host.openBoundedRead(await openRequest("big", { packageHex: "00".repeat(65_537) }));
    assert.equal(bigPackage.code, "invalid-request");
  });
});

test("a frame over the host's limit is refused with a correlated answer and the host keeps serving", async () => {
  await withHost(async ({ open }) => {
    const host = open();
    const huge = [fact(NODE_A, atom(DOCUMENT, "61".repeat(5_000_000)))];
    const refused = await host.openBoundedRead(await openRequest("huge", { facts: huge }));
    assert.equal(refused.kind, "obstructed");
    assert.equal(refused.code, "frame-too-large");
    await openSession(host, "after", FACTS);
  });
});

test("the adapter never wedges on a response that breaks its schema", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "jedit-fake-host-"));
  try {
    const fake = path.join(directory, "fake-host.mjs");
    await writeFile(fake, `#!/usr/bin/env node
import { createInterface } from "node:readline";
let seen = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { requestId } = JSON.parse(line);
  seen += 1;
  const bad = { kind: "bounded-read-opened", requestId, sessionKey: "", packageId: "not-a-hash" };
  const good = { kind: "obstructed", requestId, code: "invalid-request", message: "fine" };
  process.stdout.write(JSON.stringify(seen === 1 ? bad : good) + "\\n");
}
`, { mode: 0o755 });
    const host = createEchoBoundedReadHostProcess({ binaryPath: fake, walDirectory: directory });
    try {
      const first = await host.openBoundedRead(await openRequest("a"));
      assert.equal(first.kind, "obstructed");
      assert.equal(first.code, "echo-host-protocol-obstructed");
      const second = await host.openBoundedRead(await openRequest("b"));
      assert.equal(second.code, "invalid-request", "the next request is still served");
    } finally {
      await host.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

/** The host binary with raw lines on its stdin: the wire contract without the adapter. */
function rawHost(wal, lines) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.JEDIT_ECHO_HOST_BIN, [], {
      env: { ...process.env, JEDIT_ECHO_WAL_DIR: wal },
      stdio: ["pipe", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", reject);
    child.on("close", () => resolve(out.split("\n").filter(Boolean).map((line) => JSON.parse(line))));
    for (const line of lines) child.stdin.write(`${line}\n`);
    child.stdin.end();
  });
}

const BAD_READ = JSON.stringify({
  address: { warpId: WARP, nodeId: NODE_A, typeId: DOCUMENT }, expectedHex: "", budget: -1, aperture: [], basis: "current",
});

test("the wire contract: requestId is the first field, exactly as `{\"requestId\":N,`; anything else is refused, and a payload the host cannot decode keeps its id", async () => {
  await withHost(async ({ wal }) => {
    const tick = (id) => `{"requestId":${id},"kind":"bounded-read-tick","sessionKey":"k"}`;
    const pad = "x".repeat(9_000_000);
    const responses = await rawHost(wal, [
      `{"requestId":7,"kind":"bounded-read-submit","sessionKey":"k","reads":[${BAD_READ}]}`,
      '{"kind":"bounded-read-tick","requestId":8,"sessionKey":"k"}',
      '{"requestId" : 9,"kind":"bounded-read-tick","sessionKey":"k"}',
      `{"requestId":42,"kind":"bounded-read-tick","sessionKey":"k","pad":"${pad}"}`,
      `{"requestId" : 43,"kind":"bounded-read-tick","sessionKey":"k","pad":"${pad}"}`,
      `{"kind":"bounded-read-tick","pad":"${pad}","requestId":44}`,
      tick(10),
    ]);
    const brief = responses.map(({ requestId, kind, code }) => [requestId, kind, code]);
    assert.deepEqual(brief, [
      [7, "obstructed", "invalid-protocol-request"],
      [0, "obstructed", "invalid-protocol-request"],
      [0, "obstructed", "invalid-protocol-request"],
      [42, "obstructed", "frame-too-large"],
      [0, "obstructed", "frame-too-large"],
      [0, "obstructed", "frame-too-large"],
      [10, "obstructed", "invalid-request"],
    ]);
  });
});

test("the adapter refuses a semantic budget that is not a non-negative safe integer, and keeps working", async () => {
  await withHost(async ({ open }) => {
    const host = open();
    await openSession(host, "budget", FACTS);
    for (const budget of [-1, 1.5, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY]) {
      const refused = await host.submitBoundedReads({ sessionKey: "budget", reads: [read(NODE_A, ALPHA, { budget })] });
      assert.equal(refused.kind, "obstructed", String(budget));
      assert.equal(refused.code, "invalid-request", String(budget));
    }
    const [ok] = await settle(host, "budget", [read(NODE_A, ALPHA)]);
    assert.equal(ok.posture, "committed");
  });
});

test("an uncorrelated error response fails one request, not the adapter", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "jedit-fake-host-"));
  try {
    const fake = path.join(directory, "fake-host.mjs");
    await writeFile(fake, `#!/usr/bin/env node
import { createInterface } from "node:readline";
let seen = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { requestId } = JSON.parse(line);
  seen += 1;
  const uncorrelated = { kind: "obstructed", requestId: 0, code: "invalid-protocol-request", message: "m" };
  const good = { kind: "obstructed", requestId, code: "invalid-request", message: "fine" };
  process.stdout.write(JSON.stringify(seen === 1 ? uncorrelated : good) + "\\n");
}
`, { mode: 0o755 });
    const host = createEchoBoundedReadHostProcess({ binaryPath: fake, walDirectory: directory });
    try {
      const first = await host.tickBoundedRead({ sessionKey: "a" });
      assert.equal(first.code, "invalid-protocol-request");
      const second = await host.tickBoundedRead({ sessionKey: "a" });
      assert.equal(second.code, "invalid-request", "the next request is still served");
    } finally {
      await host.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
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
