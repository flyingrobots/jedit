import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { git } from './git-fixture-helpers.mjs';
import { relockMutationLock, verifyMutationLock } from '../scripts/deps/low-u-mutation-relock.mjs';

const PATCH_PATH = 'mutations/low-u.patch';
const OLD_PATCH = 'old patch\n';
const NEW_PATCH = 'new patch\n';
const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'jedit-low-u-relock-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const echo = path.join(root, 'echo');
  mkdirSync(path.join(echo, 'mutations'), { recursive: true });
  git(echo, 'init', '-q');
  const commit = (message, patch) => {
    if (patch !== undefined) writeFileSync(path.join(echo, PATCH_PATH), patch);
    git(echo, 'add', '-A');
    git(echo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', message);
    return git(echo, 'rev-parse', 'HEAD').trim();
  };
  const oldCommit = commit('old', OLD_PATCH);
  const newCommit = commit('new', NEW_PATCH);
  const bare = commit('no patch change');
  const lowU = path.join(root, 'low-u');
  mkdirSync(lowU);
  writeFileSync(path.join(lowU, 'vendored.patch'), OLD_PATCH);
  const lock = {
    schema: 'jedit.w9-low-u-mutation-lock/v1',
    echo: { commit: oldCommit, patchPath: PATCH_PATH, mutatedFile: 'x.rs' },
    vendoredPatch: { path: 'vendored.patch', sha256: sha256Hex(OLD_PATCH) },
  };
  writeFileSync(path.join(lowU, 'mutation.lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
  return { echo, lowU, oldCommit, newCommit, bare, lock: () => JSON.parse(readFileSync(path.join(lowU, 'mutation.lock.json'), 'utf8')) };
}

test('a relock to a new Echo revision moves the lock, the vendored patch and its hash together', (t) => {
  const f = fixture(t);
  verifyMutationLock({ lowUDirectory: f.lowU, echoRepository: f.echo });
  relockMutationLock({ lowUDirectory: f.lowU, echoRepository: f.echo, echoCommit: f.newCommit });
  assert.equal(f.lock().echo.commit, f.newCommit);
  assert.equal(f.lock().vendoredPatch.sha256, sha256Hex(NEW_PATCH));
  assert.equal(readFileSync(path.join(f.lowU, 'vendored.patch'), 'utf8'), NEW_PATCH);
  verifyMutationLock({ lowUDirectory: f.lowU, echoRepository: f.echo });
});

test('a mismatch between the lock, the vendored patch and Echo fails', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.lowU, 'vendored.patch'), 'tampered\n');
  assert.throws(() => verifyMutationLock({ lowUDirectory: f.lowU, echoRepository: f.echo }), /vendored patch/);
  writeFileSync(path.join(f.lowU, 'vendored.patch'), OLD_PATCH);
  const lock = f.lock();
  lock.echo.commit = f.newCommit;
  writeFileSync(path.join(f.lowU, 'mutation.lock.json'), JSON.stringify(lock));
  assert.throws(() => verifyMutationLock({ lowUDirectory: f.lowU, echoRepository: f.echo }), /Echo's patch/);
});

test('a relock to a revision without the patch fails', (t) => {
  const f = fixture(t);
  assert.throws(() => relockMutationLock({
    lowUDirectory: f.lowU, echoRepository: f.echo, echoCommit: 'f'.repeat(40),
  }), /patch/);
});
