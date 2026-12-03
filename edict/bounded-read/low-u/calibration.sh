#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
# © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>
#
# Calibrates the W9 low-U mutation run (flyingrobots/echo#1085, option 3): it
# runs mutation.sh with a patch that leaves the guard's price intact, and
# succeeds only if the run FAILS because the bound did not become M + 7. A run
# that passed without the mutation would prove nothing.

set -euo pipefail

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly here
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

if W9_MUTATION_PATCH="$here/calibration/guard-price-intact.patch" "$here/mutation.sh" >"$log" 2>&1; then
  cat "$log"
  echo "CALIBRATION FAILED: the mutation run passed without the mutation" >&2
  exit 1
fi
# Only the intact result, M + 8 = 1048584, with the package unchanged, passes.
if ! grep -q '^W9-LOW-U-RED calculated=1048584 unchanged=true: ' "$log"; then
  cat "$log"
  echo "CALIBRATION FAILED: the run failed, but it did not observe the intact bound M + 8" >&2
  exit 1
fi
grep '^W9-LOW-U-RED ' "$log"
echo "W9 low-U calibration: the run fails when the mutation does not take effect (expected)"
