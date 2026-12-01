// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// Runs the bounded-read package chain on disposable copies of the application,
// so adversarial edits never touch the checkout.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testsDirectory = path.dirname(fileURLToPath(import.meta.url));
const applicationRoot = path.resolve(testsDirectory, "..");
const projectRoot = path.resolve(applicationRoot, "../..");
const CHAIN_TIMEOUT_MS = 600_000;
const SHARED_FILES = Object.freeze([
  "edict/replace-range/edict.toolchain-lock.json",
  "edict/replace-range/tests/compiler.mjs",
  "edict/replace-range/tests/verification-evidence.mjs",
]);

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "jedit-bounded-read-"));
  const application = path.join(root, "edict", "bounded-read");
  await cp(applicationRoot, application, {
    recursive: true,
    filter: (source) => source !== path.join(applicationRoot, ".build"),
  });
  for (const relative of SHARED_FILES) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await cp(path.join(projectRoot, relative), path.join(root, relative));
  }
  await symlink(path.join(projectRoot, "node_modules"), path.join(root, "node_modules"), "dir");
  return { root, application, dispose: () => rm(root, { recursive: true, force: true }) };
}

function runChain(application) {
  assert.ok(process.env.EDICT_REPO, "EDICT_REPO must name the pinned compiler checkout");
  assert.ok(process.env.ECHO_REPO, "ECHO_REPO must name the pinned Echo checkout");
  const result = spawnSync(process.execPath, [path.join(application, "tests", "package-chain.mjs")], {
    encoding: "utf8",
    timeout: CHAIN_TIMEOUT_MS,
  });
  assert.equal(result.error, undefined, result.error?.message);
  return result;
}

async function flipOneByte(filePath, from, to) {
  const text = await readFile(filePath, "utf8");
  assert.ok(text.includes(from), `${filePath} must contain ${from}`);
  await writeFile(filePath, text.replace(from, to));
}

test("restored source builds to Echo's retained bounded-read package", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    const result = runChain(subject.application);
    assert.equal(result.status, 0, result.stderr);
    // Echo's MANIFEST.json package.sha256 for its bounded-read fixture.
    assert.match(
      result.stdout,
      /^JEDIT_BOUNDED_READ_PACKAGE_OK afd931700018312d6c0d1e249871313d2c21c0ece1ae41d1f17f2be7af9e5284$/m,
    );
    // The frontier test ran on that package in an Echo trusted host.
    assert.match(result.stdout, /^JEDIT_BOUNDED_READ_FRONTIER_OK$/m);
  } finally {
    await subject.dispose();
  }
});

test("a one-byte change to the source fails the chain", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    await flipOneByte(path.join(subject.application, "src", "ReplaceRange.edict"), "return actual;", "return actual ;");
    const result = runChain(subject.application);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /authored source differs/);
  } finally {
    await subject.dispose();
  }
});

test("a one-byte change to the lawpack configuration fails the chain", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    await flipOneByte(path.join(subject.application, "edict.lawpack.json"), "\"maxReads\": 64", "\"maxReads\": 63");
    const result = runChain(subject.application);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /LawpackOutputDrift/);
  } finally {
    await subject.dispose();
  }
});

test("the required package-chain job runs this chain", async () => {
  const workflow = await readFile(path.join(projectRoot, ".github", "workflows", "ci.yml"), "utf8");
  const job = workflow.slice(workflow.indexOf("\n  edict-replace-range:\n"), workflow.indexOf("\n  check:\n"));
  assert.match(job, /node --test edict\/bounded-read\/tests\/package-chain\.spec\.mjs/);
});
