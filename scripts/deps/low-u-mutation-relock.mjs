// The W9 low-U mutation run's lock (edict/bounded-read/low-u/mutation.lock.json)
// names an Echo commit and the SHA-256 of Echo's patch at that commit, and the
// run applies Jim's vendored copy. A relock moves all three together: the
// commit, the vendored patch (re-vendored from the new commit) and the hash,
// then checks them against Echo's object. A mismatch throws.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LOCK_FILE = 'mutation.lock.json';

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readLock(lowUDirectory) {
  return JSON.parse(readFileSync(path.join(lowUDirectory, LOCK_FILE), 'utf8'));
}

/** Echo's patch bytes at `commit`, from Git objects. */
function echoPatch(echoRepository, commit, patchPath) {
  const shown = spawnSync('git', ['-C', echoRepository, 'show', `${commit}:${patchPath}`], {
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (shown.status !== 0) {
    throw new Error(`Echo has no patch ${patchPath} at ${commit}: ${shown.stderr}`);
  }
  return shown.stdout;
}

/** Throws unless the vendored patch, the lock and Echo's patch at the locked commit agree. */
export function verifyMutationLock({ lowUDirectory, echoRepository }) {
  const lock = readLock(lowUDirectory);
  const expected = lock.vendoredPatch.sha256;
  const vendored = sha256Hex(readFileSync(path.join(lowUDirectory, lock.vendoredPatch.path)));
  if (vendored !== expected) {
    throw new Error(`the vendored patch is ${vendored}, the lock says ${expected}`);
  }
  const upstream = sha256Hex(echoPatch(echoRepository, lock.echo.commit, lock.echo.patchPath));
  if (upstream !== expected) {
    throw new Error(`Echo's patch at ${lock.echo.commit} is ${upstream}, the lock says ${expected}`);
  }
}

/** Moves the lock to `echoCommit`, re-vendors Echo's patch from it, and verifies the result. */
export function relockMutationLock({ lowUDirectory, echoRepository, echoCommit }) {
  const lock = readLock(lowUDirectory);
  const patch = echoPatch(echoRepository, echoCommit, lock.echo.patchPath);
  writeFileSync(path.join(lowUDirectory, lock.vendoredPatch.path), patch);
  lock.echo.commit = echoCommit;
  lock.vendoredPatch.sha256 = sha256Hex(patch);
  writeFileSync(path.join(lowUDirectory, LOCK_FILE), `${JSON.stringify(lock, null, 2)}\n`);
  verifyMutationLock({ lowUDirectory, echoRepository });
}
