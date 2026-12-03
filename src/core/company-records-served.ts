/** The company's records as a device reads them off the service's answer: each list read whole, or refused. */
import { isCompanyLabel } from 'midnight-identity/profile/company-label';
import { z } from 'zod';

import { companyRecordOr, type SealedCompanyRecord } from '../midnight/sealed-record-wire.js';
import { ADDRESS_SOURCES } from './ledger.js';
import { WIRING_NAMES } from './provenance.js';
import { ROSTER_ID } from './roster-record.js';
import { PROPOSAL_STATUSES, RUN_STATUSES, type SealedAccount, type SealedProposal, type SealedRun } from './types.js';

/** A sealed payload as the service carries it. */
export const sealedShape = z.object({ iv: z.string(), tag: z.string(), body: z.string() });
const wrapped = sealedShape.extend({ ephemeral: z.string() });
const filedBy = z.object({ publicKey: z.string(), signature: z.string() });
/** T or null, its key still required: where null checks are off, zod reads a `.nullable()` key as optional. */
export const orNull = <T>(schema: z.ZodType<T>): z.ZodType<T | null> => schema.nullable();
const wiring = z.enum(WIRING_NAMES).nullable().optional();

/** The account as served, its newest roster still to be read as a record of this company. */
const accountServed = z.looseObject({
  id: z.string(),
  createdAt: z.string(),
  keyEpoch: z.number(),
  signerCount: z.number(),
  memberUserIds: z.array(z.string()),
  pendingSigners: z.array(
    z.object({ id: z.string(), userId: orNull(z.string()), createdAt: z.string(), sealed: wrapped })
  ),
  wrappedKeys: z.array(wrapped.extend({ signerId: z.string() })),
  inboxPublicKey: z.string(),
  sealedRoster: sealedShape.optional(),
  sealedPolicy: sealedShape,
  contractAddress: z.string().nullable().optional(),
  companyLabel: z.string().refine(isCompanyLabel).nullable().optional(),
  addressSource: z.enum(ADDRESS_SOURCES).nullable().optional(),
  wiring,
  roster: z.unknown()
});

/** The account with its newest roster read as this company's roster record, or null when it has none yet. */
const account = accountServed.transform((served, ctx): SealedAccount & { roster: SealedCompanyRecord | null } => {
  const { roster } = served;
  if (roster === null) return { ...served, roster: null };
  const read = companyRecordOr(roster, { company: served.id, kind: 'roster', id: ROSTER_ID });
  if ('record' in read) return { ...served, roster: read.record };
  ctx.addIssue({ code: 'custom', path: ['roster'], message: `the roster served is not one: ${read.why}` });
  return z.NEVER;
});

const proposal: z.ZodType<SealedProposal> = z.looseObject({
  id: z.string(),
  accountId: z.string(),
  status: z.enum(PROPOSAL_STATUSES),
  createdAt: z.string(),
  executedAt: z.string().optional(),
  digest: z.string(),
  chainId: z.string(),
  txRef: z.string().optional(),
  approvalCount: z.number(),
  raisedAt: z.string().optional(),
  keyEpoch: z.number(),
  filedBy: filedBy.optional(),
  pays: z.string().optional(),
  sealed: sealedShape,
  retirementSignatures: z
    .array(z.object({ signedFor: z.number(), publicKey: z.string(), signature: z.string() }))
    .optional(),
  wiring
});

const run: z.ZodType<SealedRun> = z.looseObject({
  id: z.string(),
  accountId: z.string(),
  period: z.string(),
  status: z.enum(RUN_STATUSES),
  proposalIds: z.array(z.string()).optional(),
  settledAt: z.string().optional(),
  payslips: z.array(
    z.object({ wrapped, slip: sealedShape, receipt: z.object({ wrapped, sealed: sealedShape }).optional() })
  ),
  keyEpoch: z.number(),
  sealed: sealedShape,
  wiring,
  filedBy: filedBy.optional()
});

/** What the service serves for a company, each read whole: its account with its newest roster, its proposals, its runs. */
export const SERVED: {
  readonly account: z.ZodType<SealedAccount & { roster: SealedCompanyRecord | null }>;
  readonly proposals: z.ZodType<SealedProposal[]>;
  readonly runs: z.ZodType<SealedRun[]>;
} = { account, proposals: z.array(proposal), runs: z.array(run) };

/** The company's account and newest roster as served. @throws when the answer is not one. */
export const servedAccountOf = (body: unknown): SealedAccount & { roster: SealedCompanyRecord | null } =>
  SERVED.account.parse(body);

/** The company's proposals as served. @throws when the answer is not a list of them. */
export const servedProposalsOf = (body: unknown): SealedProposal[] => SERVED.proposals.parse(body);

/** The company's payroll runs as served. @throws when the answer is not a list of them. */
export const servedRunsOf = (body: unknown): SealedRun[] => SERVED.runs.parse(body);

/** The open offers of vault keys as served, each still to be read on its own. @throws when the answer is not a list. */
export const servedOffersOf = (body: unknown): unknown[] =>
  z.object({ offers: z.array(z.unknown()) }).parse(body).offers;

/**
 * What the service served, read whole by `schema`, or the caller's own refusal with zod's error as its cause.
 * @throws the error `refusal` makes when the answer does not read.
 */
export const servedOr = <T>(schema: z.ZodType<T>, body: unknown, refusal: (cause: z.ZodError) => Error): T => {
  const read = schema.safeParse(body);
  if (read.success) return read.data;
  throw refusal(read.error);
};
