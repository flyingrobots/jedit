# Bounded-read Ambyte application

This directory holds Jim's authored bounded read
`jedit.text.replace_range@1.replaceRange`: one `text.readFact` of a
`jedit.text@1.FactBytes` atom and one equality requirement on what it read.
Echo retains the package this source compiles to as its bounded-read fixture.

- `src/ReplaceRange.edict` is the source. It is byte-identical to the file Jim
  authored at `edict/replace-range-probes/buffer-decoder/control/src/` (added in
  `ac2c93d`, deleted unchanged in `9ee2435`; Git blob `1031dfc9…`) and to Echo's
  `crates/echo-edict-provider-lowerer/tests/fixtures/node-atom-read/source/ReplaceRange.edict`.
  Its line 2 imports `jedit.text@1` at `sha256:2ea16429…`, the manifest of the
  bounded-read lawpack in `vendor/atom-read/`. Jim's earlier probe
  `edict/replace-range-probes/node-atom-read/` (`f694a74`) has the same program
  but imports `sha256:add46dc1…`, the manifest of a lawpack that selected
  `compiler-produced-bounded-pure/v1` on purpose; that line is its only
  difference, and it is not the file restored here.
- `edict.application.json` is the one manifest the compiler receives, and the
  root of every other input: every file the compiler reads is a file the chain
  has verified, by path identity, not by content equality.
  `tests/application-inputs.mjs` requires the build lock to name this manifest
  and each manifest field to resolve to the path the chain checks or stages:
  `sources` to `src/ReplaceRange.edict`; `lawpacks[0].manifest`, `exports`,
  `adapter` and `targetConfiguration` to the closure files in the authoring
  document's `outputDirectory`, which the lawpack check-only build validates;
  `target.providerPackage` to the staged `.build/echo-provider`; and
  `outputDirectory` to `.build/application`. The manifest must also equal
  Echo's fixture manifest byte for byte (fixing `schema`, `coordinate` and
  `target.profile`), and the directory may hold no symbolic link.
- `edict.lawpack.json` authors `jedit.text@1` with the target configuration
  `compiler-produced-bounded-read/v1`, `maxReadBytes` 1,048,576, `maxReads` 64
  and no `graphReads`; `vendor/atom-read/` is its published closure.
- `edict.build-lock.json` records the expected package identities, copied from
  Echo's `crates/warp-core/tests/fixtures/ambyte-node-atom-read/MANIFEST.json`:
  SHA-256 `afd931700018312d6c0d1e249871313d2c21c0ece1ae41d1f17f2be7af9e5284`
  and `echo.operation-package/v1` digest
  `sha256:a2ae35d39ae74a26da916544464529bc6c7af32a76b6e6f354ef79c5063ab109`.

The compiler and Echo pins are those of
`../replace-range/edict.toolchain-lock.json`, so a relock moves both
applications.

## Package chain

`tests/package-chain.mjs` builds in a private temporary tree (a copy of this
directory without `.build`, removed on exit), so it never deletes, reuses or
follows anything under the checkout's `.build` and leaves no output there; its
result is the comparison with Echo's package. Requirements on the two repositories differ:

- Echo: every Echo input (the provider package, the fixture manifest and
  source, and the retained package hex) is extracted with `git archive` from
  Git objects at the pinned commit, so the Echo clone need only contain that
  commit; its HEAD and working tree are never read.
- Compiler: it is built from its checkout, which must be clean and at its
  pinned commit immediately before and after the build (residual: an edit
  made and reverted within the build window is not seen).
- Every git command the chain runs sets `GIT_NO_REPLACE_OBJECTS=1`, so a local
  replacement ref cannot substitute a pinned object; grafts and alternates
  cannot change the content of an object named by its hash.
- The CI job additionally checks that the Jim, compiler and Echo worktrees are
  unchanged after the run.

The chain checks that the source equals Echo's fixture source, checks the vendored
lawpack against `edict.lawpack.json`, builds the application with the pinned
compiler and Echo's provider, and fails unless the package SHA-256, its
operation-package digest and its bytes equal Echo's retained package at the
pinned Echo commit, then runs the frontier test below on that package.
`tests/package-chain.spec.mjs` runs it on disposable copies,
including a one-byte source change and a one-byte lawpack configuration change,
both of which must fail. The lawpack check fails on a configuration change
that alters the published closure; a change the compiler normalises away
(such as added whitespace) does not. The required CI job
`edict / replace-range package and pure runtime chain` runs the spec, and
`tests/ci-wiring.spec.mjs`, run by the separate `quality` job, checks that the
step exists, runs the chain with no condition, tolerance or shell override,
and that both jobs are in the `check` aggregate's `needs`.

```bash
EDICT_REPO=/path/to/compiler ECHO_REPO=/path/to/echo \
  node --test edict/bounded-read/tests/package-chain.spec.mjs
```

## Frontier test

`tests/runtime/` is a test-only crate with its own Cargo workspace, never a
product dependency. It pins its own Echo commit, which must carry
bounded-read installation (flyingrobots/echo#1090);
`scripts/deps/echo-edict-relock.mjs` moves it with the other Echo pins. After
the chain has checked the package, it runs `frontier.rs` on that package
through Echo's public trusted-host entry points:

1. `TrustedRuntimeHost::admit_echo_operation_package` and
   `install_admitted_echo_operation_package` accept the package.
2. The test builds W9's "five bytes" invocation: the ten-field
   `compiler-produced-bounded-read/v1` invocation reading the five-byte
   `document` atom `alpha`, with semantic budget 1,048,584 (`U` under
   `ambyte-tariff/2`) and a read aperture of that one node.
3. `echo_operation_action_envelope_v1` refuses it with
   `EchoOperationArtifactErrorKindV1::InvalidStructure` and the detail
   `unsupported invocation kind`: Echo cannot decode the invocation kind yet.

That is today's frontier, the same stop as Echo's
`w9_frontier_every_case_stops_at_the_action_envelope`. flyingrobots/echo#1074
owns the next step; when it lands, the test fails and must be advanced to the
next boundary. A package with one byte changed is refused at admission with
`PackageIdentityMismatch`.

This test is an additional product-level witness for Ambyte witness W9. It
does not replace Echo's conformance test: it has no oracle comparison, no
mutation run and no charge.
