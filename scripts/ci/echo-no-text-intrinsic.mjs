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

const RUST_SOURCE = /^crates\/[^/]+\/src\/.+\.rs$/;
const PACKAGE_SOURCE = /^packages\/[^/]+\/src\/.+\.(ts|tsx|js|mjs)$/;
const TEST_PATH = /(^|\/)(tests|__tests__|benches|examples|fixtures)\/|(^|\/)tests\.rs$|_tests?\.rs$|\.(test|spec)\.(ts|tsx|js|mjs)$/;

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

export function isProductionSource(file) {
  return (RUST_SOURCE.test(file) || PACKAGE_SOURCE.test(file)) && !TEST_PATH.test(file);
}

// Replaces comments with spaces (keeping line breaks) and drops every item
// marked `#[cfg(test)]`. String literals stay, because an intrinsic is named
// by a string. Raw strings, chars and lifetimes are recognised well enough to
// keep brace counting inside test items correct.
export function productionText(source, javascript = false) {
  // UTF-16 code units, the unit of `length`, `slice` and `indexOf`.
  const out = source.split('');
  const blank = (from, to) => {
    for (let index = from; index < to; index += 1) if (out[index] !== '\n') out[index] = ' ';
  };
  // Pass 1: comments. `scan` runs from `start` to the end of the source, or,
  // inside a template substitution, to its closing brace.
  const code = [];
  const scan = (start, substitution) => {
    let index = start;
    let braces = 0;
    while (index < source.length) {
      if (substitution && source[index] === '{') braces += 1;
      if (substitution && source[index] === '}' && (braces -= 1) < 0) return index + 1;
      if (javascript && source[index] === '`') {
        // Template text is a literal; each `${ .. }` is code and is scanned.
        let cursor = index + 1;
        let segment = index;
        while (cursor < source.length && source[cursor] !== '`') {
          if (source[cursor] === '\\') cursor += 2;
          else if (source[cursor] === '$' && source[cursor + 1] === '{') {
            code.push([segment, cursor + 2]);
            cursor = scan(cursor + 2, true);
            segment = cursor - 1;
          } else cursor += 1;
        }
        code.push([segment, Math.min(cursor + 1, source.length)]);
        index = cursor + 1;
        continue;
      }
      const two = source.slice(index, index + 2);
      if (two === '//') {
        const end = source.indexOf('\n', index);
        const stop = end === -1 ? source.length : end;
        blank(index, stop);
        index = stop;
      } else if (two === '/*') {
        let depth = 1;
        let cursor = index + 2;
        while (cursor < source.length && depth > 0) {
          // Rust block comments nest; JavaScript ones do not.
          if (!javascript && source.startsWith('/*', cursor)) { depth += 1; cursor += 2; } else if (source.startsWith('*/', cursor)) { depth -= 1; cursor += 2; } else cursor += 1;
        }
        blank(index, cursor);
        index = cursor;
      } else {
        const literal = literalEnd(source, index, javascript);
        if (literal > index) { code.push([index, literal]); index = literal; } else index += 1;
      }
    }
    return source.length;
  };
  scan(0, false);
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
    let end = text.length;
    for (; cursor < text.length; cursor += 1) {
      if (inLiteral(cursor)) continue;
      const character = text[cursor];
      // Brackets and parentheses nest too, so `[&str; 1]` does not end the item.
      if ('{[('.includes(character)) depth += 1;
      else if ('}])'.includes(character)) {
        depth -= 1;
        // A closer of the enclosing item ends a last variant or field before it.
        if (depth < 0) { end = cursor; break; }
        if (depth === 0 && character === '}' && !toSemicolon) { end = cursor + 1; break; }
      } else if (character === ';' && depth === 0) { end = cursor + 1; break; }
      // An enum variant, field or argument ends at its comma.
      else if (character === ',' && depth === 0 && toComma) { end = cursor + 1; break; }
    }
    blank(match.index, end);
    marker.lastIndex = end;
  }
  return out.join('');
}

// The keyword that starts a semicolon-terminated item, after any further
// attributes and visibility.
const SEMICOLON_ITEM = /^(?:\s|#\[[^\]]*\])*(?:pub(?:\([^)]*\))?\s+)?(?:const(?!\s+(?:unsafe\s+|async\s+|extern\s+(?:"[^"]*"\s+)?)*fn\b)|static|type|let)\s/;

const ITEM = /^(?:\s|#\[[^\]]*\])*(?:pub(?:\([^)]*\))?\s+)?(?:const|static|type|let|fn|impl|mod|struct|enum|trait|union|use|extern|macro_rules!|unsafe|async|default)\b/;

// The end of a string or char literal starting at `index`, or `index` if none starts there.
function literalEnd(source, index, javascript) {
  const raw = /^[bc]?r(#*)"/.exec(source.slice(index, index + 260));
  if (raw !== null && (index === 0 || !/[A-Za-z0-9_]/.test(source[index - 1]))) {
    const close = source.indexOf(`"${raw[1]}`, index + raw[0].length);
    return close === -1 ? source.length : close + 1 + raw[1].length;
  }
  if (javascript && source[index] === '/' && regexMayStart(source, index)) {
    // A regex literal: `/` in a character class or after a backslash does not close it.
    let cursor = index + 1;
    let inClass = false;
    while (cursor < source.length && source[cursor] !== '\n') {
      const character = source[cursor];
      if (character === '\\') cursor += 1;
      else if (character === '[') inClass = true;
      else if (character === ']') inClass = false;
      else if (character === '/' && !inClass) return cursor + 1;
      cursor += 1;
    }
    return index;
  }
  const quote = source[index];
  if (quote === '"' || quote === '`' || (javascript && quote === '\'')) {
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

// A `/` starts a regex, not a division, after an operator, an opening
// bracket, the start of input, or a keyword that takes an expression.
const REGEX_KEYWORD = /(?:^|[^A-Za-z0-9_$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
function regexMayStart(source, index) {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(source[cursor])) cursor -= 1;
  if (cursor < 0) return true;
  if ('(,=:[!&|?{};+-*%<>~^'.includes(source[cursor])) return true;
  if (source[cursor] === ')') {
    // `if (..) /re/`: a statement starts after a control-flow condition.
    let depth = 0;
    for (let open = cursor; open >= 0; open -= 1) {
      if (source[open] === ')') depth += 1;
      else if (source[open] === '(' && (depth -= 1) === 0) {
        return /(?:^|[^A-Za-z0-9_$.])(?:if|while|for|with)\s*$/.test(source.slice(Math.max(0, open - 12), open));
      }
    }
    return false;
  }
  return REGEX_KEYWORD.test(source.slice(Math.max(0, cursor - 11), cursor + 1));
}

/** Forbidden names in one file's production text: [{ line, name, text }]. */
export function forbiddenNames(source, file = 'x.rs') {
  const hits = [];
  productionText(source, !file.endsWith('.rs')).split('\n').forEach((line, number) => {
    for (const { name, pattern } of FORBIDDEN) {
      if (pattern.test(line)) hits.push({ line: number + 1, name, text: source.split('\n')[number].trim() });
    }
  });
  return hits;
}

/** Scans Echo's production sources at `revision`; returns { files, hits }. */
export function scanEchoRevision(echoRepository, revision) {
  const run = (...args) => execFileSync('git', args, { cwd: echoRepository, encoding: 'utf8', maxBuffer: 1 << 28 });
  const files = run('ls-tree', '-r', '--name-only', revision).split('\n').filter(isProductionSource);
  const hits = [];
  for (const file of files) {
    for (const hit of forbiddenNames(run('show', `${revision}:${file}`), file)) hits.push({ file, ...hit });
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
