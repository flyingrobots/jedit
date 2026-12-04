// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>

// Runs in the `quality` job, outside the job it checks, so replacing or
// disabling the bounded-read step cannot also silence this check.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assertAggregatePropagates, assertRequiredStep, jobNeeds } from "./workflow-steps.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CHAIN_JOB = "edict-replace-range";
const CHAIN_COMMAND = "node --test edict/bounded-read/tests/package-chain.spec.mjs";
const MUTATION_COMMAND = "edict/bounded-read/low-u/mutation.sh";
const CALIBRATION_COMMAND = "edict/bounded-read/low-u/calibration.sh";
const MUTATION_STEP = "W9 low-U mutation run (echo#1085 option 3)";
const WIRING_JOB = "quality";
const WIRING_COMMAND = "node --test edict/bounded-read/tests/ci-wiring.spec.mjs";
const AGGREGATE_JOB = "check";
// #469: the jedit-echo-host tests (charge pins, schema-2 rows, negatives).
const HOST_TESTS_JOB = "echo-host-tests";
const HOST_TESTS_COMMAND =
  "cargo +${{ steps.toolchain.outputs.rust }} test --locked --no-fail-fast --manifest-path native/jedit-echo-host/Cargo.toml";
const AGGREGATE_STEP = "Verify required jobs";

async function workflowText() {
  return readFile(path.join(projectRoot, ".github", "workflows", "ci.yml"), "utf8");
}

function assertWired(workflow) {
  assertRequiredStep(workflow, CHAIN_JOB, CHAIN_COMMAND);
  assertRequiredStep(workflow, CHAIN_JOB, MUTATION_COMMAND);
  assertRequiredStep(workflow, CHAIN_JOB, CALIBRATION_COMMAND);
  assertRequiredStep(workflow, WIRING_JOB, WIRING_COMMAND);
  assertRequiredStep(workflow, HOST_TESTS_JOB, HOST_TESTS_COMMAND);
  const needs = jobNeeds(workflow, AGGREGATE_JOB);
  for (const job of [CHAIN_JOB, WIRING_JOB, HOST_TESTS_JOB]) {
    assert.ok(needs.includes(job), `the ${AGGREGATE_JOB} aggregate must need ${job}`);
  }
  assertAggregatePropagates(workflow, AGGREGATE_JOB, AGGREGATE_STEP, [CHAIN_JOB, WIRING_JOB, HOST_TESTS_JOB]);
}

test("the required aggregate depends on the bounded-read chain step and on this check", async () => {
  assertWired(await workflowText());
});

test("the wiring check refuses each way of bypassing the chain step", async () => {
  const workflow = await workflowText();
  const step = `        run: ${CHAIN_COMMAND}\n`;
  const job = `  ${CHAIN_JOB}:\n`;
  const ignoringShell = "bash -c 'exit 0' {0}";
  const once = /^job edict-replace-range must run .* in exactly one step\n/;
  const needs = /^ {4}needs: \[ (.*) \]$/m.exec(workflow.slice(workflow.indexOf(`\n  ${AGGREGATE_JOB}:\n`)));
  assert.ok(needs);
  for (const [label, mutated, diagnostic] of [
    ["disabled step", workflow.replace(step, `        if: \${{ false }}\n${step}`), /^the step running .* must not set if\n/],
    ["tolerated step", workflow.replace(step, `        continue-on-error: true\n${step}`), /^the step running .* must not set continue-on-error\n/],
    ["commented command", workflow.replace(step, `        run: "true"\n        # ${CHAIN_COMMAND}\n`), once],
    ["replaced command", workflow.replace(step, "        run: node --version\n"), once],
    ["disabled job", workflow.replace(job, `${job}    if: \${{ false }}\n`), /^job edict-replace-range must not set if\n/],
    ["step shell", workflow.replace(step, `        shell: ${ignoringShell}\n${step}`), /^the step running .* must not set shell\n/],
    ["job default shell", workflow.replace(job, `${job}    defaults:\n      run:\n        shell: ${ignoringShell}\n`), /^job edict-replace-range must use the default shell/],
    ["workflow default shell", workflow.replace("\njobs:\n", `\ndefaults:\n  run:\n    shell: ${ignoringShell}\n\njobs:\n`), /^the workflow must use the default shell/],
    ["quoted root defaults", workflow.replace("\njobs:\n", `\n"defaults":\n  run:\n    shell: ${ignoringShell}\n\njobs:\n`), /^unsupported workflow line at the workflow root/],
    ["chain job not required", workflow.replace(needs[0], needs[0].replace(`, ${CHAIN_JOB}`, "")), /^the check aggregate must need edict-replace-range/],
    ["aggregate step shell", workflow.replace(`      - name: ${AGGREGATE_STEP}\n`, `      - name: ${AGGREGATE_STEP}\n        shell: ${ignoringShell}\n`), /^the Verify required jobs step must not set shell\n/],
    ["aggregate tolerated", workflow.replace(`      - name: ${AGGREGATE_STEP}\n`, `      - name: ${AGGREGATE_STEP}\n        continue-on-error: true\n`), /^the Verify required jobs step must not set continue-on-error\n/],
    ["aggregate not always", workflow.replace("    if: always()\n", ""), /^job check must run with if: always\(\)\n/],
    ["chain result ignored", workflow.replace(' "$EDICT_REPLACE_RANGE_RESULT"; do', "; do"), /^the Verify required jobs step must fail when edict-replace-range fails/],
    ["failure not propagated", workflow.replace('          exit "$failed"\n', "          exit 0\n"), /^the Verify required jobs step must fail when edict-replace-range fails/],
    ["failure reset", workflow.replace('          exit "$failed"\n', '          failed=0\n          exit "$failed"\n'), /^the Verify required jobs step must fail when edict-replace-range fails/],
    ["swallowed by a pipe", workflow.replace('          exit "$failed"\n', '          if [[ "$failed" != 0 ]]; then\n            false | true\n            exit 0\n          fi\n          exit 0\n'), /^the Verify required jobs step must fail when edict-replace-range fails/],
    // A trailing space after the backslash ends the line, so `exit 0` runs.
    ["trailing whitespace", workflow.replace('          exit "$failed"\n', '          echo \\ \n          exit 0\n          exit "$failed"\n'), /^the Verify required jobs step must fail when edict-replace-range fails/],
    ["aggregate job default shell", workflow.replace("    if: always()\n", `    if: always()\n    defaults:\n      run:\n        shell: ${ignoringShell}\n`), /^job check must use the default shell/],
    ["host tests not required", workflow.replace(needs[0], needs[0].replace(`, ${HOST_TESTS_JOB}`, "")), /^the check aggregate must need echo-host-tests/],
    ["host tests result ignored", workflow.replace('[[ "$ECHO_HOST_TESTS_RESULT" != "success" ]]', '[[ "$ECHO_HOST_TESTS_RESULT" == "never" ]]'), /^the Verify required jobs step must fail when echo-host-tests fails/],
    ["host tests removed", workflow.replace(`        run: ${HOST_TESTS_COMMAND}\n`, "        run: cargo --version\n"), /^job echo-host-tests must run .* in exactly one step\n/],
    ["wiring check removed", workflow.replace(`        run: ${WIRING_COMMAND}\n`, "        run: node --version\n"), /^job quality must run .* in exactly one step\n/],
  ]) {
    assert.notEqual(mutated, workflow, label);
    assert.throws(() => assertWired(mutated), { message: diagnostic }, label);
  }
});

test("the low-U mutation run is a labelled step that never builds in the ordinary target directory", async () => {
  const workflow = await workflowText();
  assert.ok(workflow.includes(`      - name: ${MUTATION_STEP}\n`), "the step carries its label");
  const step = workflow.slice(workflow.indexOf(`- name: ${MUTATION_STEP}`)).split("\n      - name:")[0];
  assert.ok(!step.includes("CARGO_TARGET_DIR"), "the step takes no shared target directory");
});
