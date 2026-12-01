// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// Derives every compiler input from the one application manifest the compiler
// receives, and refuses any manifest field that names a path other than the
// one this chain verifies or stages. Paths are compared by identity
// (resolved real path), never by content.
//
// Manifest fields: schema, coordinate (checked by the Echo byte comparison),
// sources, lawpacks[0].manifest, lawpacks[0].exports, lawpacks[0].adapter,
// lawpacks[0].targetConfiguration, target.profile (Echo byte comparison),
// target.providerPackage, outputDirectory.

import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";

export const APPLICATION_MANIFEST = "edict.application.json";
export const LAWPACK_AUTHORING = "edict.lawpack.json";
export const PROVIDER_DIRECTORY = path.join(".build", "echo-provider");
export const OUTPUT_DIRECTORY = path.join(".build", "application");
const CLOSURE_FILES = Object.freeze({
  manifest: "manifest.cbor",
  exports: "exports.cbor",
  adapter: "adapter.cbor",
  targetConfiguration: "echo-operation-configuration.cbor",
});

/** Real path of `relative` under `root`, or of its nearest existing parent joined with the rest. */
async function identity(root, relative) {
  const absolute = path.resolve(root, relative);
  try {
    return await realpath(absolute);
  } catch (error) {
    assert.equal(error.code, "ENOENT", error.message);
    return path.join(await identity(root, path.dirname(relative)), path.basename(absolute));
  }
}

async function assertSamePath(root, field, actual, expected) {
  assert.ok(typeof actual === "string", `manifest ${field} must be ${expected}`);
  assert.equal(await identity(root, actual), await identity(root, expected), `manifest ${field} must be ${expected}`);
}

/**
 * Binds the manifest's fields to the verified source, the lawpack closure
 * the check-only build validates, the staged provider and the output read.
 */
export async function bindApplicationInputs(applicationRoot, lock) {
  assert.equal(lock.application.path, APPLICATION_MANIFEST, `build lock must name the compiled manifest ${APPLICATION_MANIFEST}`);
  const manifest = JSON.parse(await readFile(path.join(applicationRoot, APPLICATION_MANIFEST), "utf8"));
  const sources = Array.isArray(manifest.sources) ? manifest.sources : [];
  assert.equal(sources.length, 1, `manifest sources must be ["${lock.source.path}"]`);
  await assertSamePath(applicationRoot, "sources", sources[0], lock.source.path);
  assert.equal(manifest.lawpacks?.length, 1, "manifest lawpacks must name one lawpack");
  const authoring = JSON.parse(await readFile(path.join(applicationRoot, LAWPACK_AUTHORING), "utf8"));
  // The check-only build validates the closure at the authoring document's
  // outputDirectory; each closure file the application consumes must be there.
  for (const [field, file] of Object.entries(CLOSURE_FILES)) {
    await assertSamePath(applicationRoot, `lawpacks[0].${field}`, manifest.lawpacks[0][field], path.join(authoring.outputDirectory, file));
  }
  await assertSamePath(applicationRoot, "target.providerPackage", manifest.target?.providerPackage, PROVIDER_DIRECTORY);
  await assertSamePath(applicationRoot, "outputDirectory", manifest.outputDirectory, OUTPUT_DIRECTORY);
}
