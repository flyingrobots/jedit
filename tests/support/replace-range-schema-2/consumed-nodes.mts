// The stored branches the authored ReplaceRange opens for one invocation
// (jedit#440, comparison (a)): the tightened schedule expands exactly these.
//
// It follows the authored plan (rope/src/Plan.edict), not the retired
// selector:
//   - build.locate from the root while one child holds [start, end];
//   - the leaf rewrite when the located leaf's result is 1-4,096 bytes;
//   - otherwise rope.find(start) and rope.find(end), flat.cut for the prefix
//     and suffix, and rope.join, through rope-build.mts, whose prefix, suffix
//     and join open the same nodes as flat.cut and rope.join (flat-cut.spec);
//   - plan.splits: rope.find(start, after) and rope.find(end, after);
//   - the witness: rope.find(offset, after) when it is given and in range;
//   - build.sameBytes: rope.find(pos, after) for each compared chunk, until
//     the first difference or the end of the range.
// A branch is opened when any of these descends through it. Every stored node
// reached is decoded and every opened branch checked by rope-reader.mts, so a
// malformed node on the consumed paths throws and the caller falls back to
// the retired selector, keeping today's malformed-input outcomes.
import { hex, unhex } from './content-address-v1.mts';
import { EdgeRecord, GraphState, NodeRecord, RecordingView } from './graph.mts';
import { RopeReader } from './rope-reader.mts';
import type { StoredNode } from './rope-reader.mts';
import { fromBytes, RopeBuilder } from './rope-build.mts';
import { MAX_LEAF_BYTES } from './schema-2-facts.mts';
import type { CaseGraph, Ids, Invocation } from './edit-schedule.mts';

// An outgoing index, so a walk over a 16 MiB rope does not scan every edge per read.
class IndexedGraph extends GraphState {
  readonly index = new Map<string, EdgeRecord[]>();
  override putEdge(record: EdgeRecord): void {
    super.putEdge(record);
    const key = `${hex(record.from)}/${hex(record.edgeType)}`;
    this.index.set(key, [...(this.index.get(key) ?? []), record]);
  }
  override outgoing(from: Uint8Array, edgeType: Uint8Array): EdgeRecord[] {
    return [...(this.index.get(`${hex(from)}/${hex(edgeType)}`) ?? [])].sort((l, r) => (hex(l.id) < hex(r.id) ? -1 : 1));
  }
}

export function caseState(graph: CaseGraph): GraphState {
  const state = new IndexedGraph();
  for (const n of graph.nodes) state.putNode(new NodeRecord(unhex(n.id), unhex(n.nodeType), unhex(n.atomType), unhex(n.atomHex)));
  for (const e of graph.edges) state.putEdge(new EdgeRecord(unhex(e.id), unhex(e.from), unhex(e.edgeType), unhex(e.to)));
  return state;
}

/** The ids of the stored branches the plan opens, or undefined when the consumed paths are malformed. */
export function consumedBranches(graph: CaseGraph | GraphState, ids: Ids, invocation: Invocation): Set<string> | undefined {
  const state = graph instanceof GraphState ? graph : caseState(graph);
  const reader = new RopeReader(new RecordingView(state));
  const opened = new Set<string>();
  const open = (node: StoredNode): readonly [StoredNode, StoredNode] => {
    opened.add(hex(node.id));
    return reader.expand(node);
  };
  try {
    const heads = state.outgoing(unhex(invocation.basisHeadId), unhex(ids.root));
    if (heads.length !== 1) return heads.length === 0 ? opened : undefined;
    const root = reader.describe(heads[0]!.to);
    const total = root.byteLength;
    const start = BigInt(invocation.startByte);
    const end = BigInt(invocation.endByte);
    const replacement = unhex(invocation.replacementHex);
    if (start > end || end > total) return undefined;

    const seek = (offset: bigint, after: boolean, quiet: boolean): readonly [StoredNode, bigint] => {
      let [node, local] = [root, offset];
      for (let depth = 0; !node.isLeaf; depth += 1) {
        if (depth > 16) throw new RangeError('find exceeds the height bound');
        const [left, right] = quiet ? reader.expand(node) : open(node);
        const goLeft = after ? local < left.byteLength : local <= left.byteLength;
        [node, local] = goLeft ? [left, local] : [right, local - left.byteLength];
      }
      return [node, local];
    };
    const find = (offset: bigint, after: boolean) => seek(offset, after, false);

    // build.locate and the leaf case.
    let [node, s, e] = [root, start, end];
    let leafCase = false;
    for (;;) {
      if (node.isLeaf) {
        const length = node.bytes.length - Number(e - s) + replacement.length;
        leafCase = length > 0 && length <= MAX_LEAF_BYTES;
        break;
      }
      const [left, right] = open(node);
      if (e <= left.byteLength) node = left;
      else if (left.byteLength <= s) [node, s, e] = [right, s - left.byteLength, e - left.byteLength];
      else break;
    }
    if (!leafCase) {
      find(start, false);
      find(end, false);
      const builder = new RopeBuilder({ expand: open } as unknown as RopeReader);
      const prefix = builder.prefix(root, start);
      const left = builder.join(prefix, fromBytes(replacement));
      builder.join(left, builder.suffix(root, end));
    }
    find(start, true);
    find(end, true);

    // The no-op decision: the witness, else the chunked comparison.
    const equalLength = start < end && end - start === BigInt(replacement.length);
    const witness = equalLength ? firstDifference((o, a) => seek(o, a, true), start, end, replacement) : undefined;
    if (witness !== undefined) find(witness, true);
    else if (start < end) {
      // sameBytes runs its first chunk for any non-empty range, and on until
      // a difference for an equal-length edit.
      let pos = start;
      while (pos < end) {
        const [leaf, local] = find(pos, true);
        const chunk = BigInt(Math.min(leaf.bytes.length - Number(local), Number(end - pos)));
        if (chunk <= 0n) break;
        const theirs = leaf.bytes.subarray(Number(local), Number(local + chunk));
        const ours = replacement.subarray(Number(pos - start), Number(pos - start + chunk));
        if (!equalLength || hex(theirs) !== hex(ours)) break;
        pos += chunk;
      }
    }
    return opened;
  } catch {
    return undefined;
  }
}

function firstDifference(find: (offset: bigint, after: boolean) => readonly [StoredNode, bigint], start: bigint, end: bigint,
  replacement: Uint8Array): bigint | undefined {
  let pos = start;
  while (pos < end) {
    const [leaf, local] = find(pos, true);
    const chunk = Math.min(leaf.bytes.length - Number(local), Number(end - pos));
    if (chunk <= 0) return undefined;
    for (let i = 0; i < chunk; i += 1) {
      if (leaf.bytes[Number(local) + i] !== replacement[Number(pos - start) + i]) return pos + BigInt(i);
    }
    pos += BigInt(chunk);
  }
  return undefined;
}

