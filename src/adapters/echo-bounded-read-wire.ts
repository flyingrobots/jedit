import { z } from 'zod';
import {
  EchoBoundedReadOutcomeKinds,
  EchoBoundedReadPostures,
} from '../ports/echo-bounded-read-host.js';

const NodeSchema = z.object({ warpId: z.string().min(1), nodeId: z.string().min(1) });
const AddressSchema = NodeSchema.extend({ typeId: z.string().min(1) });

const ObservationSchema = z.object({
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
  charge: z.number().int().nonnegative(),
  canonicalHex: z.string().regex(/^(?:[0-9a-f]{2})+$/u),
  outcome: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('value'), bytesHex: z.string().regex(/^(?:[0-9a-f]{2})*$/u) }),
    z.object({ kind: z.literal('failure'), code: z.string().min(1) }),
  ]),
  reads: z.array(AddressSchema.extend({ kind: z.string().min(1) })),
});

const ViolationSchema = z.object({
  code: z.string().min(1),
  capability: z.string().nullable(),
  charge: z.number().int().nonnegative(),
  bound: z.number().int().nonnegative().optional(),
});

const PostureSchema = z.enum([
  EchoBoundedReadPostures.Committed,
  EchoBoundedReadPostures.Failed,
  EchoBoundedReadPostures.RefusedStale,
  EchoBoundedReadPostures.RefusedOutsideKeys,
  EchoBoundedReadPostures.ReadOutsideAperture,
  EchoBoundedReadPostures.Violated,
  EchoBoundedReadPostures.AdmissionObstructed,
  EchoBoundedReadPostures.Unsettled,
  EchoBoundedReadPostures.UnknownSubmission,
]);

const ResultSchema = z.object({
  submissionId: z.string().regex(/^[0-9a-f]{64}$/u),
  posture: PostureSchema,
  commitId: z.string().optional(),
  decidedByCommitId: z.string().optional(),
  evaluationBasisId: z.string().optional(),
  observation: ObservationSchema.optional(),
  violation: ViolationSchema.optional(),
  stoppedAt: NodeSchema.optional(),
  obstruction: z.string().optional(),
});

export const WireBoundedReadOpenedSchema = z.object({
  kind: z.literal(EchoBoundedReadOutcomeKinds.Opened),
  requestId: z.number().int().nonnegative(),
  sessionKey: z.string().min(1),
  packageId: z.string().regex(/^[0-9a-f]{64}$/u),
});

export const WireBoundedReadSettledSchema = z.object({
  kind: z.literal(EchoBoundedReadOutcomeKinds.Settled),
  requestId: z.number().int().nonnegative(),
  results: z.array(ResultSchema),
  halted: z.object({ code: z.string().min(1), message: z.string() }).optional(),
});

export const WireBoundedReadClosedSchema = z.object({
  kind: z.literal(EchoBoundedReadOutcomeKinds.Closed),
  requestId: z.number().int().nonnegative(),
  sessionKey: z.string().min(1),
});
