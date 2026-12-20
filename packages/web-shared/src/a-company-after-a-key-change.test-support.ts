import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import type { SealedProposal, SealedRun } from '../../../src/core/types.js';
import type { ManifestEntry } from '../../../src/midnight/record-manifest.js';
import type { HeldVersion } from '../../../src/midnight/records-held.js';
import { type DirectorySeat, emptyDirectory } from '../../../src/midnight/seat-directory.js';
import { aOneSeatDirectory } from '../../../src/testing/a-companys-records-read-here.js';
import { noOneOffsHere } from '../../../src/testing/no-one-offs.js';
import type { FilingJudge } from './http-sealed-pool-store.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';
import type { SpendingPoliciesHere } from './spending-policy-read-here.js';
import type { DirectoryHere } from './vault-page-doors.js';

/** The directory versions a test company has: its change of the key is the third. */
const VERSIONS = [1, 2, 3];

/**
 * A company's directory as a device reads it with its records after a change of the key was anchored in batch
 * `rotatedIn` (none when the key never changed): the versions the records anchor, and those entered and waiting.
 */
export const aDirectoryAfterTheKeyChanged = async (c: {
  readonly company: string;
  readonly seats: readonly DirectorySeat[];
  readonly rotatedIn: number | null;
  readonly asked: DirectoryHere['records']['asked'];
  readonly history: ReadonlyMap<string, readonly HeldVersion[]>;
  readonly waiting: readonly ManifestEntry[];
}): Promise<DirectoryHere> => {
  const first = c.seats[0];
  if (first === undefined) throw new Error('a company here has at least one seat');
  const base = await aOneSeatDirectory(c.company, first.person, first.signingKey, first.seat);
  return {
    ...base,
    dir: {
      ...emptyDirectory(c.company),
      version: 3,
      seats: [...c.seats],
      ...(c.rotatedIn === null ? {} : { rotations: [{ version: 3, epoch: 1, keyCheck: 'cc'.repeat(32), after: 2 }] })
    },
    holders: { ...base.holders, seats: c.seats.map((x) => x.seat), approvals: 1, seatBar: 1 },
    records: {
      ...base.records,
      asked: c.asked,
      history: c.history,
      notYetAnchored: c.waiting,
      directory: new Map(
        VERSIONS.map((v) => [
          v,
          {
            digest: v.toString(16).padStart(64, '0'),
            batch: v === 3 ? (c.rotatedIn ?? 0) : 0,
            held: { approvals: 1, signerRoot: '00'.repeat(32), signers: [] }
          }
        ])
      )
    }
  };
};

/** A proposal as the service holds it, sealed under the company's key at `keyEpoch`, filed by the key `by`. */
export const aSealedProposal = (company: string, id: string, keyEpoch: number, by: string): SealedProposal => ({
  id,
  accountId: company,
  status: 'open',
  keyEpoch,
  approvalCount: 0,
  digest: 'dd'.repeat(32),
  chainId: 'ee'.repeat(32),
  createdAt: 'now',
  sealed: { iv: '11'.repeat(12), tag: '22'.repeat(16), body: '33' },
  filedBy: { publicKey: by, signature: '00'.repeat(64) }
});

/** A payroll run as the service holds it, sealed under the company's key at epoch 0, that raised `proposalId`. */
export const aSealedRun = (company: string, id: string, proposalId: string, by: string): SealedRun => ({
  id,
  accountId: company,
  keyEpoch: 0,
  proposalIds: [proposalId],
  sealed: { iv: '11'.repeat(12), tag: '22'.repeat(16), body: '33' },
  payslips: [],
  filedBy: { publicKey: by, signature: '00'.repeat(64) },
  period: '2030-01',
  status: 'draft'
});

const unread = async (): Promise<never> => {
  throw new Error("only the company's runs and proposals are read here");
};

/** The company's records as a device reads them, answering `served` and refusing every other read by name. */
export const recordsServing = (served: Partial<CompanyRecordsHere> = {}): CompanyRecordsHere => ({
  directory: unread,
  runs: unread,
  people: unread,
  state: async () => null,
  policy: unread,
  payments: {
    payKeyCircuits: pureCircuits,
    paidOnceOf: () => {
      throw new Error('not read here');
    },
    paidMovementOf: () => {
      throw new Error('not read here');
    },
    read: unread
  },
  roundIdentity: pureCircuits,
  oneOffs: noOneOffsHere(),
  ...served
});

/** A vault's spending policies a test never reads: every read refused by name. */
export const POLICIES_NEVER_READ: SpendingPoliciesHere = {
  versions: unread,
  file: unread,
  me: { signerId: 's1', wrappingSecret: '02'.repeat(32) },
  keys: unread,
  onChain: unread,
  grantReaders: unread
};

/** A judge that believes every version and notes the epoch each was asked to be held to. */
export const aJudgeNoting = (asked: { kind: string; sealedAt: number | undefined }[]): FilingJudge =>
  Object.assign(
    (_filer: string | null, kind: string, _key: string, _read: unknown, _newest?: boolean, sealedAt?: number) => {
      asked.push({ kind, sealedAt });
      return null;
    },
    {
      pastItsBoundary: () => false,
      withheld: () => null,
      neverEntered: () => false,
      heldBehind: () => false
    }
  );
