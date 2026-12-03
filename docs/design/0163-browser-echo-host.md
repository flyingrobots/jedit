# ADR 0163: Browser Echo Host Strategy (`jedit#423`)

- **Status:** Accepted
- **Date:** 2026-12-02
- **Issue:** `flyingrobots/jedit#423` (unblocks `flyingrobots/jedit#424`, `flyingrobots/jedit#425`, `flyingrobots/wesley#965`)

## Context

`jedit` (`jim`) interacts with text buffers through `EchoTextContractHostPort` (`src/ports/echo-text-contract-host.ts`). In the native CLI, `createEchoTextContractHostProcess()` spawns the compiled Rust `native/jedit-echo-host` binary over stdio pipes. Browser runtimes cannot spawn child processes.

## Decision

Implement a pure-TypeScript in-memory `EchoTextContractHostPort` adapter (`src/adapters/web/web-echo-host.ts`) for browser embeddings (`mountJimBrowser`) rather than compiling `native/jedit-echo-host` to `wasm32-unknown-unknown` in the first browser milestone.

## Rationale

- `native/jedit-echo-host` depends on Tokio/WAL/filesystem crates that would require a separate `wasm32` feature profile and WebWorker host.
- A pure-TS `EchoTextContractHostPort` over UTF-8 byte-indexed buffer strings satisfies the exact `openBuffer`, `replaceRange`, `declareCheckpoint`, and `observeWindow` contract with zero extra WASM payload and zero Node.js imports.
- Downstream `ProductionTextSession` and `createWorkspaceRuntime` remain identical between native CLI and browser.
