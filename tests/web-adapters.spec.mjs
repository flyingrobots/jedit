import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createWebFileSystem } from '../dist/adapters/web/web-filesystem.js';
import { createWebEchoHost } from '../dist/adapters/web/web-echo-host.js';

describe('web adapters', () => {
  it('persists writable files to storage and protects read-only files', () => {
    const store = new Map();
    const storage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    const fs = createWebFileSystem(
      {
        '/workspace/schema.graphql': { content: 'type User { id: ID! }', readOnly: false },
        '/workspace/build/wesley.ir.json': { content: '{}', readOnly: true },
      },
      { storage },
    );

    fs.editorFile.saveEditorFile('/workspace/schema.graphql', ['type Post { id: ID! }']);
    assert.equal(store.get('jim.web./workspace/schema.graphql'), 'type Post { id: ID! }');

    fs.editorFile.saveEditorFile('/workspace/build/wesley.ir.json', ['tampered']);
    assert.equal(fs.getFile('/workspace/build/wesley.ir.json')?.content, '{}');
  });

  it('applies replaceRange and observeWindow in pure-TS Echo host', async () => {
    const changes = [];
    const host = createWebEchoHost((path, text) => changes.push({ path, text }));
    const opened = await host.openBuffer({
      bufferKey: 'k1',
      initialText: 'type User {}',
      projectionPath: '/workspace/schema.graphql',
      hostBasis: { kind: 'missing' },
    });
    assert.equal(opened.kind, 'opened');
    const replaced = await host.replaceRange({
      bufferId: opened.bufferId,
      startByte: 5,
      endByte: 9,
      insertText: 'Post',
    });
    assert.equal(replaced.kind, 'applied');
    const observed = await host.observeWindow({
      bufferId: opened.bufferId,
      basisHeadId: replaced.headId,
      startByte: 0,
      endByte: 64,
      maxBytes: 64,
    });
    assert.equal(observed.kind, 'observed');
    assert.equal(observed.text, 'type Post {}');
    assert.equal(changes.length, 1);
  });
});
