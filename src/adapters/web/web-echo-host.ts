import {
  EchoTextHostOutcomeKinds,
  type EchoTextContractHostPort,
  type EchoTextHostCheckpointOutcome,
  type EchoTextHostCheckpointRequest,
  type EchoTextHostObserveOutcome,
  type EchoTextHostObserveRequest,
  type EchoTextHostOpenOutcome,
  type EchoTextHostOpenRequest,
  type EchoTextHostReplaceOutcome,
  type EchoTextHostReplaceRequest,
  type EchoTextHostWindowLine,
} from '../../ports/echo-text-contract-host.js';

interface WebBufferState {
  readonly bufferId: string;
  readonly bufferKey: string;
  readonly projectionPath: string | null;
  text: string;
  headId: string;
  version: number;
  tick: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function computeLines(text: string): readonly EchoTextHostWindowLine[] {
  const parts = text.split('\n');
  const out: EchoTextHostWindowLine[] = [];
  let byteOffset = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const lineText = parts[i] ?? '';
    const lineBytes = encoder.encode(lineText).byteLength;
    out.push({
      lineNumber: i + 1,
      startByte: byteOffset,
      endByte: byteOffset + lineBytes,
      text: lineText,
    });
    byteOffset += lineBytes + 1;
  }
  return out;
}

export function createWebEchoHost(
  onBufferChanged?: (projectionPath: string | null, text: string) => void,
): EchoTextContractHostPort {
  const byId = new Map<string, WebBufferState>();
  const idByKey = new Map<string, string>();
  let seq = 0;

  return {
    async openBuffer(request: EchoTextHostOpenRequest): Promise<EchoTextHostOpenOutcome> {
      seq += 1;
      const existingId = idByKey.get(request.bufferKey);
      const bufferId = existingId ?? `web-buf-${seq}`;
      const state: WebBufferState = {
        bufferId,
        bufferKey: request.bufferKey,
        projectionPath: request.projectionPath,
        text: request.initialText,
        headId: `head-${seq}`,
        version: 1,
        tick: seq,
      };
      byId.set(bufferId, state);
      idByKey.set(request.bufferKey, bufferId);

      return {
        kind: EchoTextHostOutcomeKinds.Opened,
        bufferId,
        bufferKey: state.bufferKey,
        projectionPath: state.projectionPath,
        headId: state.headId,
        rootNodeId: null,
        byteLength: encoder.encode(state.text).byteLength,
        lineCount: state.text.split('\n').length,
        bufferVersion: state.version,
        importAnchor: {
          headId: state.headId,
          hostBasis: request.hostBasis,
        },
      };
    },

    async replaceRange(request: EchoTextHostReplaceRequest): Promise<EchoTextHostReplaceOutcome> {
      const state = byId.get(request.bufferId);
      if (!state) {
        return {
          kind: EchoTextHostOutcomeKinds.Obstructed,
          code: 'missing-buffer',
          message: `Unknown buffer ${request.bufferId}`,
        };
      }
      seq += 1;
      const bytes = encoder.encode(state.text);
      const start = Math.max(0, Math.min(bytes.length, request.startByte));
      const end = Math.max(start, Math.min(bytes.length, request.endByte));
      const before = decoder.decode(bytes.subarray(0, start));
      const after = decoder.decode(bytes.subarray(end));
      state.text = `${before}${request.insertText}${after}`;
      state.version += 1;
      state.tick = seq;
      state.headId = `head-${seq}`;
      onBufferChanged?.(state.projectionPath, state.text);

      return {
        kind: EchoTextHostOutcomeKinds.Applied,
        bufferId: state.bufferId,
        bufferKey: state.bufferKey,
        projectionPath: state.projectionPath,
        headId: state.headId,
        rootNodeId: null,
        byteLength: encoder.encode(state.text).byteLength,
        lineCount: state.text.split('\n').length,
        bufferVersion: state.version,
        receiptId: `web-rcpt-${seq}`,
        admittedTickId: `web-tick-${seq}`,
      };
    },

    async declareCheckpoint(request: EchoTextHostCheckpointRequest): Promise<EchoTextHostCheckpointOutcome> {
      const state = byId.get(request.bufferId);
      if (!state) {
        return {
          kind: EchoTextHostOutcomeKinds.Obstructed,
          code: 'missing-buffer',
          message: `Unknown buffer ${request.bufferId}`,
        };
      }
      seq += 1;
      const byteLength = encoder.encode(state.text).byteLength;
      return {
        kind: EchoTextHostOutcomeKinds.CheckpointDeclared,
        bufferId: state.bufferId,
        bufferKey: state.bufferKey,
        projectionPath: state.projectionPath,
        headId: state.headId,
        rootNodeId: null,
        byteLength,
        lineCount: state.text.split('\n').length,
        bufferVersion: state.version,
        checkpointId: `web-ckpt-${seq}`,
        basisHeadId: request.basisHeadId,
        basisByteLength: byteLength,
        reason: request.reason,
        receiptId: `web-rcpt-${seq}`,
        admittedTickId: `web-tick-${seq}`,
      };
    },

    async observeWindow(request: EchoTextHostObserveRequest): Promise<EchoTextHostObserveOutcome> {
      const state = byId.get(request.bufferId);
      if (!state) {
        return {
          kind: EchoTextHostOutcomeKinds.Obstructed,
          code: 'missing-buffer',
          message: `Unknown buffer ${request.bufferId}`,
        };
      }
      const bytes = encoder.encode(state.text);
      const startByte = Math.max(0, Math.min(bytes.length, request.startByte));
      const endByte = Math.max(startByte, Math.min(bytes.length, request.endByte, startByte + request.maxBytes));
      const sliceText = decoder.decode(bytes.subarray(startByte, endByte));
      return {
        kind: EchoTextHostOutcomeKinds.Observed,
        worldlineId: 'web-worldline',
        readingId: `web-read-${state.tick}`,
        observerPlanId: 'web-observer',
        packageArtifactHash: 'web-echo',
        bufferId: state.bufferId,
        basisHeadId: state.headId,
        rootNodeId: null,
        byteLength: bytes.byteLength,
        lineCount: state.text.split('\n').length,
        startByte,
        endByte,
        text: sliceText,
        lines: computeLines(sliceText),
        support: [],
        resolvedWorldlineTick: state.tick,
        commitHash: state.headId,
      };
    },
  };
}
