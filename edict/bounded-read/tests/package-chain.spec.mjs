// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// Runs the bounded-read package chain on disposable copies of the application,
// so adversarial edits never touch the checkout.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildCompiler } from "../../replace-range/tests/compiler.mjs";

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

test("a manifest redirected to an identical copy of the source fails the chain", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    const source = path.join(subject.application, "src", "ReplaceRange.edict");
    await cp(source, path.join(subject.application, "src", "Copy.edict"));
    await flipOneByte(path.join(subject.application, "edict.application.json"), "src/ReplaceRange.edict", "src/Copy.edict");
    const result = runChain(subject.application);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /manifest sources must be /);
  } finally {
    await subject.dispose();
  }
});

test("the restored source is the historical file Jim authored", async () => {
  // `git rev-parse ac2c93d:edict/replace-range-probes/buffer-decoder/control/src/ReplaceRange.edict`,
  // the file deleted in 9ee2435 (unchanged in between).
  const bytes = await readFile(path.join(applicationRoot, "src", "ReplaceRange.edict"));
  const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  assert.equal(blob, "1031dfc9a975505723006992b0a4f89e2fc647f4");
});

test("a manifest redirected to an identical copy of the provider fails the chain", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    await cp(
      path.join(process.env.ECHO_REPO, "schemas", "edict-provider", "package", "v1"),
      path.join(subject.application, "provider-copy"),
      { recursive: true },
    );
    await flipOneByte(path.join(subject.application, "edict.application.json"), ".build/echo-provider", "provider-copy");
    const result = runChain(subject.application);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /manifest target\.providerPackage must be /);
  } finally {
    await subject.dispose();
  }
});

test("a symbolic link at the build root is refused before anything is removed", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    const target = path.join(subject.root, "elsewhere");
    const sentinels = ["echo-provider", "application"].map((name) => path.join(target, name, "sentinel"));
    for (const sentinel of sentinels) {
      await mkdir(path.dirname(sentinel), { recursive: true });
      await writeFile(sentinel, "must survive\n");
    }
    await symlink(target, path.join(subject.application, ".build"), "dir");
    const result = runChain(subject.application);
    for (const sentinel of sentinels) {
      await access(sentinel);
    }
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /build root must be a directory, not a symbolic link/);
  } finally {
    await subject.dispose();
  }
});

async function copyWithin(application, from, to) {
  await mkdir(path.dirname(path.join(application, to)), { recursive: true });
  await cp(path.join(application, from), path.join(application, to), { recursive: true });
}

async function editJson(filePath, edit) {
  const value = JSON.parse(await readFile(filePath, "utf8"));
  edit(value);
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

const MANIFEST_REDIRECTS = [
  ["lawpacks[0].manifest", "vendor/atom-read/manifest.cbor", (m, to) => { m.lawpacks[0].manifest = to; }],
  ["lawpacks[0].exports", "vendor/atom-read/exports.cbor", (m, to) => { m.lawpacks[0].exports = to; }],
  ["lawpacks[0].adapter", "vendor/atom-read/adapter.cbor", (m, to) => { m.lawpacks[0].adapter = to; }],
  [
    "lawpacks[0].targetConfiguration",
    "vendor/atom-read/echo-operation-configuration.cbor",
    (m, to) => { m.lawpacks[0].targetConfiguration = to; },
  ],
];

for (const [field, from, redirect] of MANIFEST_REDIRECTS) {
  test(`a manifest ${field} redirected to an identical copy fails the chain`, { timeout: CHAIN_TIMEOUT_MS }, async () => {
    const subject = await fixture();
    try {
      const to = `vendor/copy/${path.basename(from)}`;
      await copyWithin(subject.application, from, to);
      await editJson(path.join(subject.application, "edict.application.json"), (m) => redirect(m, to));
      const result = runChain(subject.application);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(`manifest ${field.replace(/[[\].]/g, "\\$&")} must be `));
    } finally {
      await subject.dispose();
    }
  });
}

test("a manifest outputDirectory moved elsewhere fails the chain", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    await editJson(path.join(subject.application, "edict.application.json"), (m) => { m.outputDirectory = ".build/other"; });
    const result = runChain(subject.application);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /manifest outputDirectory must be /);
  } finally {
    await subject.dispose();
  }
});

test("a build lock naming another manifest fails the chain", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    await copyWithin(subject.application, "edict.application.json", "copy.application.json");
    await editJson(path.join(subject.application, "edict.build-lock.json"), (l) => { l.application.path = "copy.application.json"; });
    await cp(
      path.join(process.env.ECHO_REPO, "schemas", "edict-provider", "package", "v1"),
      path.join(subject.application, "provider-copy"),
      { recursive: true },
    );
    await flipOneByte(path.join(subject.application, "edict.application.json"), ".build/echo-provider", "provider-copy");
    const result = runChain(subject.application);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /build lock must name the compiled manifest edict\.application\.json/);
  } finally {
    await subject.dispose();
  }
});

test("a lawpack published to a second directory fails the chain", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    const authoring = path.join(subject.application, "edict.lawpack.json");
    await flipOneByte(authoring, "\"maxReads\": 64", "\"maxReads\": 63");
    await flipOneByte(authoring, "\"outputDirectory\": \"vendor/atom-read\"", "\"outputDirectory\": \"vendor/second\"");
    // Publish the changed lawpack to the second directory, as an author would.
    const toolchain = JSON.parse(await readFile(path.join(subject.root, SHARED_FILES[0]), "utf8"));
    const published = spawnSync(buildCompiler(process.env.EDICT_REPO, toolchain.rust.toolchain), [], {
      cwd: subject.application,
      encoding: "utf8",
      input: `${JSON.stringify({ schema: "edict.compiler.settings/v1", type: "compilerSettings", operation: "build", lawpack: "edict.lawpack.json" })}\n`,
    });
    assert.equal(published.status, 0, published.stdout);
    const result = runChain(subject.application);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /manifest lawpacks\[0\]\.manifest must be vendor\/second\/manifest\.cbor/);
  } finally {
    await subject.dispose();
  }
});

test("an invalid output path is refused before the provider directory is removed", { timeout: CHAIN_TIMEOUT_MS }, async () => {
  const subject = await fixture();
  try {
    const sentinel = path.join(subject.application, ".build", "echo-provider", "sentinel");
    await mkdir(path.dirname(sentinel), { recursive: true });
    await writeFile(sentinel, "must survive\n");
    const elsewhere = path.join(subject.root, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, path.join(subject.application, ".build", "application"), "dir");
    const result = runChain(subject.application);
    await access(sentinel);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /output directory must be a directory, not a symbolic link/);
  } finally {
    await subject.dispose();
  }
});
