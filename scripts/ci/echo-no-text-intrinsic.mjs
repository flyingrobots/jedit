// SPDX-License-Identifier: Apache-2.0 OR LicenseRef-MIND-UCAL-1.0
// © James Ross Ω FLYING•ROBOTS <https://github.com/flyingrobots>
// The Echo no-text-intrinsic gate (#296). Jim's ReplaceRange must run as an
// authored package on Echo's generic effect host; Echo itself must not know
// about text. For every Echo revision this checkout pins, the gate scans
// Echo's production sources and fails on any ReplaceRange, rope, split, join,
// balance, Buffer or TextWindow name, in code or in a string literal (where an
// intrinsic name would live). Comments and `#[cfg(test)]` items are not
// production code and are skipped. Usage:
//   node scripts/ci/echo-no-text-intrinsic.mjs <echo git repository> [jedit root]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ECHO_SOURCE = /git\+https:\/\/github\.com\/flyingrobots\/echo(?:\?[^#"]*)?#([0-9a-f]{40})/g;
const TOOLCHAIN_LOCK = 'edict/replace-range/edict.toolchain-lock.json';

// Each pattern names a text concept that belongs to Jim, not to Echo.
export const FORBIDDEN = Object.freeze([
  { name: 'ReplaceRange', pattern: /replace_?range/i },
  { name: 'rope', pattern: /(?<![a-z])rope/i },
  { name: 'TextWindow', pattern: /text_?window/i },
  // Jim's Buffer node type, not a generic byte buffer (`buffer`, `ContentBuffer`).
  { name: 'Buffer', pattern: /(?<![A-Za-z_])Buffer(?![A-Za-z])|jedit\.text\.buffer/ },
  { name: 'Jim text namespace', pattern: /jedit\.text/i },
  { name: 'balance', pattern: /(?<![a-z])(re)?balanc/i },
  { name: 'split/join of rope structure', pattern: /(split|join)_?(leaf|leaves|node|nodes|rope|text|spine|branch)/i },
]);

// Every Rust file is production unless it sits in a crate root's own
// `tests/`, `benches/` or `examples/` directory: those are Cargo test, bench
// and example targets and never link into a library or binary. That covers
// `build.rs`, nested crates, `xtask/` and module folders under `src` with
// test-like names. Crates nested inside such a directory (Echo's top-level
// `tests/*` harness crates) are test tooling outside the workspace and are
// excluded with it. Any other file is skipped only when `testOnlyModule`
// proves every `mod` loading it is `#[cfg(test)]` (#455).
const RUST_SOURCE = /\.rs$/;
const CARGO_TARGET_DIRECTORY = /^(?:(.*)\/)?(tests|benches|examples)$/;
/** Default crate roots when no tree is known: the top level, `crates/*` and `xtask`. */
const DEFAULT_CRATE_ROOT = (dir) => dir === '' || dir === 'xtask' || /^crates\/[^/]+$/.test(dir);
const PACKAGE_SOURCE = /^packages\/[^/]+\/src\/.+\.(ts|tsx|js|mjs)$/;
const PACKAGE_TEST_PATH = /(^|\/)(tests|__tests__|benches|examples|fixtures)\/|\.(test|spec)\.(ts|tsx|js|mjs)$/;

/** Every Echo commit the jedit checkout at `root` pins, from Cargo.lock files and the toolchain lock. */
export function pinnedEchoRevisions(root) {
  const revisions = new Set();
  const locks = execFileSync('git', ['ls-files', '*Cargo.lock'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean);
  for (const lock of locks) {
    for (const match of readFileSync(path.join(root, lock), 'utf8').matchAll(ECHO_SOURCE)) revisions.add(match[1]);
  }
  revisions.add(JSON.parse(readFileSync(path.join(root, TOOLCHAIN_LOCK), 'utf8')).echo.commit);
  return [...revisions].sort();
}

export function isProductionSource(file, isCrateRoot = DEFAULT_CRATE_ROOT) {
  if (RUST_SOURCE.test(file)) {
    const parts = file.split('/');
    for (let depth = 1; depth < parts.length; depth += 1) {
      const target = CARGO_TARGET_DIRECTORY.exec(parts.slice(0, depth).join('/'));
      if (target !== null && isCrateRoot(target[1] ?? '')) return false;
    }
    return true;
  }
  return PACKAGE_SOURCE.test(file) && !PACKAGE_TEST_PATH.test(file);
}

// Replaces comments with spaces (keeping line breaks) and drops every item
// marked `#[cfg(test)]`. String literals stay, because an intrinsic is named
// by a string. Raw strings, chars and lifetimes are recognised well enough to
// keep brace counting inside test items correct.
export function productionText(source) {
  // UTF-16 code units, the unit of `length`, `slice` and `indexOf`.
  const out = source.split('');
  const blank = (from, to) => {
    for (let index = from; index < to; index += 1) if (out[index] !== '\n') out[index] = ' ';
  };
  // Pass 1: comments.
  const code = [];
  let index = 0;
  while (index < source.length) {
    const two = source.slice(index, index + 2);
    if (two === '//') {
      const end = source.indexOf('\n', index);
      const stop = end === -1 ? source.length : end;
      blank(index, stop);
      index = stop;
    } else if (two === '/*') {
      // Rust block comments nest.
      let depth = 1;
      let cursor = index + 2;
      while (cursor < source.length && depth > 0) {
        if (source.startsWith('/*', cursor)) { depth += 1; cursor += 2; } else if (source.startsWith('*/', cursor)) { depth -= 1; cursor += 2; } else cursor += 1;
      }
      blank(index, cursor);
      index = cursor;
    } else {
      const literal = literalEnd(source, index);
      if (literal > index) { code.push([index, literal]); index = literal; } else index += 1;
    }
  }
  const inLiteral = (position) => code.some(([from, to]) => position >= from && position < to);
  // Pass 2: `#[cfg(test)]` items.
  const text = out.join('');
  const marker = /#\[cfg\(test\)\]/g;
  let match;
  while ((match = marker.exec(text)) !== null) {
    if (inLiteral(match.index)) continue;
    let cursor = match.index + match[0].length;
    // `const`, `static`, `type` and `let` items run to their top-level `;`, even
    // through initializer blocks such as `if a { .. } else { .. }`.
    const toSemicolon = SEMICOLON_ITEM.test(text.slice(cursor, cursor + 400));
    // Only a variant, field or argument (no item keyword) ends at a comma;
    // `impl<A, B>` and `where` clauses do not.
    const toComma = !ITEM.test(text.slice(cursor, cursor + 400));
    let depth = 0;
    let angles = 0;
    let firstComma = -1;
    let end = text.length;
    for (; cursor < text.length; cursor += 1) {
      if (inLiteral(cursor)) continue;
      const character = text[cursor];
      // Brackets and parentheses nest too, so `[&str; 1]` does not end the item.
      if ('{[('.includes(character)) depth += 1;
      // Generic arguments nest for a field's comma: `Result<u8, Rope>,`.
      // At the item's own level, a `<` opens generic arguments only right after a name (`G<`, `::<`), so
      // a shift (`1 << 2`) or a spaced comparison does not.
      else if (depth === 0 && character === '<' && /[A-Za-z0-9_:]/.test(text[cursor - 1] ?? '') && !'<='.includes(text[cursor + 1])) angles += 1;
      else if (depth === 0 && character === '>' && !'-='.includes(text[cursor - 1])) angles = Math.max(0, angles - 1);
      else if ('}])'.includes(character)) {
        depth -= 1;
        // A closer of the enclosing item ends a last variant or field before it.
        // If an unclosed `<` carried removal this far, fall back to the first
        // top-level comma, so removal never runs past the variant or field.
        if (depth < 0) { end = angles > 0 && firstComma >= 0 ? firstComma + 1 : cursor; break; }
        // A const-generic brace (`G<{1}>`) does not end a field or signature.
        if (depth === 0 && character === '}' && !toSemicolon && angles === 0) { end = cursor + 1; break; }
      } else if (character === ';' && depth === 0) { end = cursor + 1; break; }
      // An enum variant, field or argument ends at its comma.
      else if (character === ',' && depth === 0 && toComma) {
        if (firstComma < 0) firstComma = cursor;
        if (angles === 0) { end = cursor + 1; break; }
      }
    }
    blank(match.index, end);
    marker.lastIndex = end;
  }
  return out.join('');
}

// The keyword that starts a semicolon-terminated item, after any further
// attributes and visibility.
const SEMICOLON_ITEM = /^(?:\s|#\[[^\]]*\])*(?:pub(?:\([^)]*\))?\s+)?(?:const(?!\s+(?:unsafe\s+|async\s+|extern\s+(?:"[^"]*"\s+)?)*fn\b)|static|type|let)\s/;

const ITEM = /^(?:\s|#\[[^\]]*\])*(?:pub(?:\([^)]*\))?\s+)?(?:const|static|type|let|fn|impl|mod|struct|enum|trait|use|extern|macro_rules!|unsafe|async)\b|^(?:\s|#\[[^\]]*\])*(?:pub(?:\([^)]*\))?\s+)?(?:union|default)\s+[A-Za-z_]/;
// `union` and `default` are keywords only before a name, so `union: u8` is a field.

// The end of a string or char literal starting at `index`, or `index` if none starts there.
function literalEnd(source, index) {
  const raw = /^[bc]?r(#*)"/.exec(source.slice(index, index + 260));
  if (raw !== null && (index === 0 || !/[A-Za-z0-9_]/.test(source[index - 1]))) {
    const close = source.indexOf(`"${raw[1]}`, index + raw[0].length);
    return close === -1 ? source.length : close + 1 + raw[1].length;
  }
  const quote = source[index];
  if (quote === '"') {
    let cursor = index + 1;
    while (cursor < source.length && source[cursor] !== quote) cursor += source[cursor] === '\\' ? 2 : 1;
    return cursor + 1;
  }
  if (quote === '\'') {
    const char = /^'(\\.[^']*|[^'\\])'/.exec(source.slice(index, index + 16));
    if (char !== null) return index + char[0].length;
  }
  return index;
}

/** Forbidden names in one file's production text: [{ line, name, text }]. */
export function forbiddenNames(source, file = 'x.rs') {
  const hits = [];
  // Package sources are scanned raw: JavaScript lexing (regex context, JSX
  // text, templates) has too many ways to mistake code for a comment, and a
  // name in a package comment failing closed costs only a rewording.
  (file.endsWith('.rs') ? productionText(source) : source).split('\n').forEach((line, number) => {
    for (const { name, pattern } of FORBIDDEN) {
      if (pattern.test(line)) hits.push({ line: number + 1, name, text: source.split('\n')[number].trim() });
    }
  });
  return hits;
}

/**
 * The files a production file `namer` may pull in with `#[path]` or
 * `include!`: every `.rs` string literal in its production `text`, resolved
 * against the namer's directory and against its module directory.
 */
export function pathTargets(namer, text) {
  const dir = path.posix.dirname(namer);
  const stem = path.posix.basename(namer, '.rs');
  const targets = new Set();
  for (const match of text.matchAll(/"([^"\\\n]*\.rs)"/g)) {
    targets.add(path.posix.normalize(path.posix.join(dir, match[1])));
    if (!['mod', 'lib', 'main'].includes(stem)) targets.add(path.posix.normalize(path.posix.join(dir, stem, match[1])));
  }
  return targets;
}

/**
 * True when the Rust module file `file` is loaded only under `#[cfg(test)]`.
 * `read(path)` returns a file's text or null. Some parent module file must
 * declare `mod <name>;`, and each declaring parent must either gate every
 * declaration with `#[cfg(test)]` or itself be test-only. A parent whose
 * production text names the file (`include!`, `#[path]`), or any match in
 * membership of `named` (files production code pulls in by `#[path]` or
 * `include!`), leaves it unproven, so it is scanned. Crate roots have no
 * parent and are never test-only; Cargo target files are passed in `named`.
 */
export function testOnlyModule(file, read, named = new Set(), memo = new Map()) {
  if (!file.endsWith('.rs')) return false;
  if (memo.has(file)) return memo.get(file);
  memo.set(file, false);
  const parts = file.split('/');
  const leaf = parts.pop();
  if (named.has(file)) return false;
  const name = leaf === 'mod.rs' ? parts.pop() : leaf.slice(0, -3);
  if (name === undefined || ['lib', 'main', 'build'].includes(name)) return false;
  const dir = parts.join('/');
  const up = parts.slice(0, -1).join('/');
  const last = parts[parts.length - 1];
  const join = (...segments) => segments.filter(Boolean).join('/');
  const parents = [join(dir, 'lib.rs'), join(dir, 'main.rs'), join(dir, 'mod.rs')];
  if (last !== undefined) parents.push(join(up, `${last}.rs`));
  const declaration = new RegExp(`(^|[^A-Za-z0-9_])mod\\s+${name}\\s*;`);
  let declared = false;
  for (const candidate of parents) {
    const source = read(candidate);
    if (source === null || !declaration.test(source)) continue;
    declared = true;
    const production = productionText(source);
    if (production.includes(`${name}.rs`) || production.includes(`${name}/`)) return false;
    if (declaration.test(production) && !testOnlyModule(candidate, read, named, memo)) return false;
  }
  memo.set(file, declared);
  return declared;
}

/** Scans Echo's production sources at `revision`; returns { files, hits }. */
export function scanEchoRevision(echoRepository, revision) {
  const run = (...args) => execFileSync('git', args, { cwd: echoRepository, encoding: 'utf8', maxBuffer: 1 << 28 });
  const tree = run('ls-tree', '-r', '--name-only', revision).split('\n').filter(Boolean);
  const present = new Set(tree);
  const crateRoots = new Set(tree.filter((file) => /(^|\/)Cargo\.toml$/.test(file)).map((file) => path.posix.dirname(file).replace(/^\.$/, '')));
  const sources = new Map();
  const read = (file) => {
    if (!present.has(file)) return null;
    if (!sources.has(file)) sources.set(file, run('show', `${revision}:${file}`));
    return sources.get(file);
  };
  const byPath = (file) => isProductionSource(file, (dir) => crateRoots.has(dir));
  const namers = tree.filter((file) => file.endsWith('.rs') && /\b(path|include)\b/.test(read(file) ?? ''));
  // Only production code can pull a file into production, so `named` holds
  // the targets of the production files that use `path` or `include!`. Being
  // named can make more files production, so repeat until nothing changes.
  // A file a Cargo.toml names as a target (`path = "src/worker.rs"`) builds on
  // its own, whatever `mod` declarations also load it.
  const targets = tree.filter((file) => /(^|\/)Cargo\.toml$/.test(file)).flatMap((manifest) =>
    [...read(manifest).matchAll(/\bpath\s*=\s*"([^"]+\.rs)"/g)]
      .map((match) => path.posix.normalize(path.posix.join(path.posix.dirname(manifest), match[1]))));
  let named = new Set(targets);
  let files;
  for (;;) {
    const memo = new Map();
    const current = named;
    // A target-directory file that production code pulls in by `#[path]` or
    // `include!` is production too; `testOnlyModule` then leaves it unproven.
    files = tree.filter((file) => (byPath(file) || current.has(file)) && !testOnlyModule(file, read, current, memo));
    const scanned = new Set(files);
    const next = new Set([...targets, ...namers.filter((file) => scanned.has(file))
      .flatMap((file) => [...pathTargets(file, productionText(read(file)))])]);
    if (next.size === named.size && [...next].every((file) => named.has(file))) break;
    named = next;
  }
  const hits = [];
  for (const file of files) {
    for (const hit of forbiddenNames(read(file), file)) hits.push({ file, ...hit });
  }
  return { files: files.length, hits };
}

function main() {
  const [echoRepository, root = process.cwd()] = process.argv.slice(2);
  if (echoRepository === undefined) throw new Error('usage: echo-no-text-intrinsic.mjs <echo repository> [jedit root]');
  const revisions = pinnedEchoRevisions(root);
  let failed = revisions.length === 0;
  for (const revision of revisions) {
    const { files, hits } = scanEchoRevision(echoRepository, revision);
    process.stdout.write(`echo ${revision}: ${files} production source files scanned, ${hits.length} text names\n`);
    for (const hit of hits) process.stdout.write(`  ${hit.file}:${hit.line} ${hit.name}: ${hit.text}\n`);
    if (files === 0 || hits.length > 0) failed = true;
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
