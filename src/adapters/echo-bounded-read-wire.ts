import { z } from 'zod';
import {
  EchoBoundedReadOutcomeKinds,
  EchoBoundedReadPostures,
  EchoBoundedReadViolationCodes,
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

const WireInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * Echo's rules, at this boundary: `charge-exceeds-bound` carries a bound
 * below its charge, and no other violation carries one.
 */
const ViolationSchema = z.object({
  code: z.string().min(1),
  capability: z.string().nullable(),
  charge: WireInteger,
  bound: WireInteger.optional(),
}).superRefine((violation, context) => {
  const carriesBound = violation.code === EchoBoundedReadViolationCodes.ChargeExceedsBound;
  if (carriesBound !== (violation.bound !== undefined)) {
    context.addIssue({ code: 'custom', path: ['bound'], message: 'bound is present exactly for charge-exceeds-bound' });
  } else if (violation.bound !== undefined && violation.charge <= violation.bound) {
    context.addIssue({ code: 'custom', path: ['charge'], message: 'charge must exceed the bound' });
  }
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
