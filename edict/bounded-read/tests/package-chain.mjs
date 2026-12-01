// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// Builds Jim's authored bounded read with the pinned Ambyte compiler and the
// pinned Echo provider, and proves the package equals the one Echo retains as
// its bounded-read fixture, byte for byte.
//
//   EDICT_REPO=DIR ECHO_REPO=DIR node edict/bounded-read/tests/package-chain.mjs
//
// The pins are the ReplaceRange toolchain lock's, so one relock moves both
// applications. Prints `JEDIT_BOUNDED_READ_PACKAGE_OK <sha256>`, then runs the
// frontier test in tests/runtime on that package, which prints
// `JEDIT_BOUNDED_READ_FRONTIER_OK`.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { cp, lstat, mkdir, readdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildCompiler } from "../../replace-range/tests/compiler.mjs";
import { canonicalArtifactDigest } from "../../replace-range/tests/verification-evidence.mjs";

const PACKAGE_DOMAIN = "echo.operation-package/v1";
const PROVIDER_PACKAGE = path.join("schemas", "edict-provider", "package", "v1");
export const PACKAGE_OK_MARKER = "JEDIT_BOUNDED_READ_PACKAGE_OK";
const FRONTIER_MARKER = "JEDIT_BOUNDED_READ_FRONTIER_OK";
const RUNTIME_TIMEOUT_MS = 1_800_000;

function run(command, arguments_, options = {}) {
  const result = spawnSync(command, arguments_, {
    cwd: options.cwd,
    encoding: "utf8",
    input: options.input,
    env: { ...process.env, ...options.env },
    timeout: options.timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    throw new Error(`${command} exited with status ${result.status}`);
  }
  return result.stdout.trim();
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function verifyGitCheckout(repository, expectedCommit, label) {
  assert.ok(repository, `${label} repository path is required`);
  const git = (...arguments_) => run("git", ["-C", repository, ...arguments_]);
  assert.equal(
    await realpath(git("rev-parse", "--show-toplevel")),
    await realpath(repository),
    `${label} path must be the checkout root`,
  );
  assert.equal(git("rev-parse", "HEAD"), expectedCommit, `${label} commit mismatch`);
  assert.equal(
    git("status", "--porcelain=v1", "--untracked-files=all"),
    "",
    `${label} checkout must be clean`,
  );
}

function compile(compiler, applicationRoot, settings) {
  run(compiler, [], {
    cwd: applicationRoot,
    input: `${JSON.stringify({
      schema: "edict.compiler.settings/v1",
      type: "compilerSettings",
      operation: "build",
      ...settings,
    })}\n`,
  });
}

/** The application must compile exactly one source: the verified file. */
async function verifyApplicationSource(applicationRoot, lock) {
  const application = JSON.parse(await readFile(path.join(applicationRoot, "edict.application.json"), "utf8"));
  const sources = Array.isArray(application.sources) ? application.sources : [];
  const resolved = await Promise.all(sources.map((source) => realpath(path.resolve(applicationRoot, source))));
  assert.deepEqual(
    resolved,
    [await realpath(path.join(applicationRoot, lock.source.path))],
    "the application must compile exactly the verified source",
  );
}

/**
 * The manifest selects every other compiler input (lawpack closure files,
 * target configuration, provider package, output directory). Requiring Echo's
 * fixture manifest byte for byte binds each to the files this chain checks or
 * stages, and refusing symbolic links keeps those paths from pointing elsewhere.
 */
async function verifyApplicationManifest(applicationRoot, echoRepository, lock) {
  const manifest = await readFile(path.join(applicationRoot, lock.application.path));
  const echoManifest = await readFile(path.join(echoRepository, lock.application.echoFixture));
  assert.ok(manifest.equals(echoManifest), "application manifest differs from Echo's fixture manifest");
  await rejectSymlinks(applicationRoot);
}

async function rejectSymlinks(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === ".build") {
      continue;
    }
    const entryPath = path.join(directory, entry.name);
    assert.equal(entry.isSymbolicLink(), false, `symbolic link is forbidden: ${entryPath}`);
    if (entry.isDirectory()) {
      await rejectSymlinks(entryPath);
    }
  }
}

/** The source must be Echo's retained fixture source, byte for byte. */
async function verifySource(applicationRoot, echoRepository, lock) {
  await verifyApplicationSource(applicationRoot, lock);
  const source = await readFile(path.join(applicationRoot, lock.source.path));
  const echoSource = await readFile(path.join(echoRepository, lock.source.echoFixture));
  assert.equal(sha256Hex(source), lock.source.sha256, "authored source differs from the build lock");
  assert.ok(source.equals(echoSource), "authored source differs from Echo's fixture source");
  await verifyApplicationManifest(applicationRoot, echoRepository, lock);
}

/** Compares the built package with the lock and with Echo's retained bytes. */
async function verifyPackage(packageBytes, echoRepository, lock) {
  const expected = lock.executablePackage;
  assert.equal(packageBytes.length, expected.byteLength, "package length differs from Echo's fixture");
  assert.equal(sha256Hex(packageBytes), expected.rawSha256, "package SHA-256 differs from Echo's fixture");
  assert.equal(
    canonicalArtifactDigest(PACKAGE_DOMAIN, packageBytes).toString("hex"),
    expected.digest.slice("sha256:".length),
    "operation-package digest differs from Echo's fixture",
  );
  const retainedHex = await readFile(path.join(echoRepository, expected.echoRetainedHex), "utf8");
  assert.ok(
    packageBytes.equals(Buffer.from(retainedHex.trim(), "hex")),
    "package bytes differ from Echo's retained package",
  );
}

/**
 * Fails unless `directory` is absent or a real directory, so a recursive
 * removal under it can never follow a symbolic link out of the checkout.
 */
async function requireRealDirectory(directory, label) {
  let metadata;
  try {
    metadata = await lstat(directory);
  } catch (error) {
    if (error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  assert.ok(!metadata.isSymbolicLink(), `${label} must be a directory, not a symbolic link: ${directory}`);
  assert.ok(metadata.isDirectory(), `${label} must be a directory: ${directory}`);
}

/** Builds the application under `applicationRoot` and returns the package path. */
export async function buildBoundedRead({ applicationRoot, edictRepository, echoRepository }) {
  const toolchain = JSON.parse(await readFile(
    path.join(applicationRoot, "..", "replace-range", "edict.toolchain-lock.json"),
    "utf8",
  ));
  const lock = JSON.parse(await readFile(path.join(applicationRoot, "edict.build-lock.json"), "utf8"));
  assert.equal(lock.schema, "jedit.edict-bounded-read-build-lock/v1");
  await verifyGitCheckout(edictRepository, toolchain.edict.commit, "Ambyte compiler");
  await verifyGitCheckout(echoRepository, toolchain.echo.commit, "Echo");
  await verifySource(applicationRoot, echoRepository, lock);

  const compiler = buildCompiler(edictRepository, toolchain.rust.toolchain);
  compile(compiler, applicationRoot, { lawpack: "edict.lawpack.json", checkOnly: true });
  const buildRoot = path.join(applicationRoot, ".build");
  const provider = path.join(buildRoot, "echo-provider");
  const output = path.join(buildRoot, "application");
  await requireRealDirectory(buildRoot, "build root");
  for (const [directory, label] of [[provider, "provider directory"], [output, "output directory"]]) {
    await requireRealDirectory(directory, label);
    await rm(directory, { recursive: true, force: true });
  }
  await mkdir(provider, { recursive: true });
  await cp(path.join(echoRepository, PROVIDER_PACKAGE), provider, { recursive: true });
  compile(compiler, applicationRoot, { application: "edict.application.json" });

  const packagePath = path.join(output, "executable-operation-package.cbor");
  await verifyPackage(await readFile(packagePath), echoRepository, lock);
  return { packagePath, sha256: lock.executablePackage.rawSha256, toolchain: toolchain.rust.toolchain };
}

/**
 * Runs the frontier test (tests/runtime, its own Echo pin) on the package
 * this build compiled, and returns its marker once it ran.
 */
export function runFrontier({ applicationRoot, packagePath, toolchain }) {
  const output = run("cargo", [
    `+${toolchain}`, "test", "--locked", "--manifest-path",
    path.join(applicationRoot, "tests", "runtime", "Cargo.toml"),
    "--test", "frontier", "--", "--nocapture", "--test-threads=1",
  ], {
    cwd: applicationRoot,
    timeout: RUNTIME_TIMEOUT_MS,
    env: {
      CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR ?? path.join(applicationRoot, ".build", "runtime-target"),
      JEDIT_BOUNDED_READ_PACKAGE: packagePath,
    },
  });
  // Test output may share a line with the harness's progress text.
  assert.ok(output.includes(FRONTIER_MARKER), "the frontier test did not run");
  return FRONTIER_MARKER;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const applicationRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const built = await buildBoundedRead({
    applicationRoot,
    edictRepository: process.env.EDICT_REPO,
    echoRepository: process.env.ECHO_REPO,
  });
  process.stdout.write(`${PACKAGE_OK_MARKER} ${built.sha256}\n`);
  process.stdout.write(`${runFrontier({ applicationRoot, ...built })}\n`);
}
