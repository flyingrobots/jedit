#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
# © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>
#
# W9 low-U mutation run (flyingrobots/echo#1085, option 3). MUTATION RUN, not
# conformance.
#
# Makes a scratch copy of Echo at the exact commit Jim pins (from Git objects,
# never a working tree), applies Echo's own checked-in patch there (Jim's
# vendored copy, whose SHA-256 is checked against the lock and against Echo's
# object at that commit), and runs low-u-mutation.mjs: it builds Jim's host
# and the package rewriter against the mutated Echo in a scratch
# CARGO_TARGET_DIR, makes the consistent low-bound package from Jim's own
# source, and drives the read through Jim's product host and the editor's
# TypeScript adapter. Neither the checkout nor the ordinary build or run is
# touched.
#
# Requires EDICT_REPO (the pinned compiler checkout, as for the package chain)
# and ECHO_REPO (a clone containing the pinned Echo commit).
# W9_MUTATION_PATCH overrides the patch only to calibrate the run
# (low-u-calibration.sh): a patch that leaves the effective price intact must
# make it fail.

set -euo pipefail

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd -- "$here/../../.." && pwd)"
readonly here root
: "${EDICT_REPO:?EDICT_REPO is required}"
: "${ECHO_REPO:?ECHO_REPO is required}"
export GIT_NO_REPLACE_OBJECTS=1

lock="$here/mutation.lock.json"
field() { node -e 'const l = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); console.log(process.argv[2].split(".").reduce((v, k) => v[k], l));' "$lock" "$1"; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }

commit="$(field echo.commit)"
source_path="$(field echo.patchPath)"
mutated_file="$(field echo.mutatedFile)"
expected="$(field vendoredPatch.sha256)"
vendored="$here/$(field vendoredPatch.path)"
readonly commit source_path mutated_file expected vendored

# The vendored patch is Echo's, byte for byte, at the pinned commit.
actual="$(sha256 <"$vendored")"
[[ "$actual" == "$expected" ]] || { echo "the vendored patch differs from the lock: $actual" >&2; exit 1; }
upstream="$(git -C "$ECHO_REPO" show "$commit:$source_path" | sha256)"
[[ "$upstream" == "$expected" ]] || { echo "Echo's patch at $commit differs from the lock: $upstream" >&2; exit 1; }
echo "vendored patch SHA-256 $expected equals Echo's $source_path at $commit"

patch_file="${W9_MUTATION_PATCH:-$vendored}"
if [[ "$patch_file" != "$vendored" ]]; then
  echo "CALIBRATION: the patch is overridden by $(basename -- "$patch_file")"
fi

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
# Always its own target directory inside the scratch tree: never shared with
# the ordinary build, whatever the caller exported.
export CARGO_TARGET_DIR="$scratch/target"

mkdir "$scratch/echo"
git -C "$ECHO_REPO" archive --format=tar "$commit" | tar -x -C "$scratch/echo"
git -C "$ECHO_REPO" show "$commit:$mutated_file" >"$scratch/unmutated.rs"

(
  cd "$scratch/echo"
  git apply --check "$patch_file"
  patch -p1 <"$patch_file"
)
if cmp -s "$scratch/unmutated.rs" "$scratch/echo/$mutated_file"; then
  echo "the mutation did not change the scratch copy" >&2
  exit 1
fi

cd "$root"
node --test edict/bounded-read/tests/low-u-marker.spec.mjs
W9_LOW_U_SCRATCH="$scratch" node edict/bounded-read/tests/low-u-mutation.mjs
