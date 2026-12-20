/** A recovery's file: the one shape a wallet saves, hands on and is handed, made again from its parts. */
import { HEX64 } from '../../../src/core/crypto.js';
import type { ResumesFrom } from '../../../src/midnight/record-tree.js';
import { PROPOSAL_FILE_FORMAT, type ProposalFile } from './proposal-file.js';

const DIGITS = /^(?:0|[1-9][0-9]{0,15})$/u;

/** Whether a proposal's change is a recovery of the company's records. */
export const isARecoveryChange = (change: unknown): boolean =>
  typeof change === 'object' && change !== null && (change as { kind?: unknown }).kind === 'recover-anchor';

/**
 * A recovery's file (resumed-from header, last time, latest recovery's head when raised, the batch its raiser's header
 * makes, its salt and the time it was raised, in milliseconds), or refused as not one.
 */
export const recoveryOf = (
  file: ProposalFile
): {
  readonly resumesFrom: ResumesFrom;
  readonly latest: number;
  readonly lastRecovery: string;
  readonly batch: string;
  readonly salt: string;
  readonly raisedAt: number;
} => {
  if (file.change.kind !== 'recover-anchor' || file.resumesFrom === undefined || file.raisedAt === undefined) {
    throw new Error(
      "this file is not a recovery of the company's records. Nothing was built or sent. Open it where the change it names is made"
    );
  }
  return {
    resumesFrom: file.resumesFrom,
    latest: Number(file.change.latest),
    lastRecovery: String(file.change.lastRecovery).toLowerCase(),
    batch: String(file.change.batch).toLowerCase(),
    salt: file.salt.toLowerCase(),
    raisedAt: Number(file.raisedAt)
  };
};

/** What a recovery's file says it does, in the same words on every device that makes the file. */
export const recoverySummary = (seq: number, latest: number): string =>
  `Recover the company's records from batch ${seq}, giving up every batch after it, which the raising device could not check, ` +
  `if it is carried out before ${new Date(latest * 1000).toISOString()}`;

/** A recovery's file in parts, each a fact the chain or the raise fixed: what a wallet hands back, and is handed, in place of the file. */
export interface RecoveryParts {
  readonly company: string;
  readonly account: string;
  readonly chainId: string;
  readonly salt: string;
  /** The last time it may be carried out, in seconds. */
  readonly latest: string;
  readonly lastRecovery: string;
  /** The batch the raising seat's header makes, which only that seat can carry out. */
  readonly batch: string;
  readonly resumesFrom: ResumesFrom;
  /** When the raising seat made its header, in milliseconds. */
  readonly raisedAt: string;
}

/** Whether these are a recovery's parts: every identity, salt, head and root thirty-two bytes, the time and batch number whole. */
export const isRecoveryParts = (p: RecoveryParts): boolean =>
  [p.chainId, p.salt, p.lastRecovery, p.batch, p.resumesFrom.head, p.resumesFrom.root, p.account].every((s) =>
    HEX64.test(s)
  ) &&
  DIGITS.test(p.latest) &&
  DIGITS.test(p.raisedAt) &&
  Number.isSafeInteger(p.resumesFrom.seq) &&
  p.resumesFrom.seq >= 0;

/** A recovery's parts, as its file carries them; the inverse of `recoveryFileOf`. */
export const recoveryPartsOf = (file: ProposalFile): RecoveryParts => {
  const { resumesFrom, latest, lastRecovery, batch, raisedAt } = recoveryOf(file);
  return {
    company: file.company,
    account: file.account,
    chainId: file.chainId,
    salt: file.salt,
    latest: String(latest),
    lastRecovery,
    batch,
    resumesFrom,
    raisedAt: String(raisedAt)
  };
};

/**
 * A recovery's file made again from its parts, word for word as its raiser saved it; believed in nothing, since every
 * step checks it against the chain, where a changed part names another proposal.
 */
export const recoveryFileOf = (p: RecoveryParts): ProposalFile => ({
  format: PROPOSAL_FILE_FORMAT,
  company: p.company,
  account: p.account.toLowerCase(),
  change: {
    kind: 'recover-anchor',
    resumesFrom: p.resumesFrom.head.toLowerCase(),
    latest: p.latest,
    lastRecovery: p.lastRecovery.toLowerCase(),
    batch: p.batch.toLowerCase()
  },
  salt: p.salt.toLowerCase(),
  chainId: p.chainId.toLowerCase(),
  summary: recoverySummary(p.resumesFrom.seq, Number(p.latest)),
  resumesFrom: {
    seq: p.resumesFrom.seq,
    head: p.resumesFrom.head.toLowerCase(),
    root: p.resumesFrom.root.toLowerCase()
  },
  raisedAt: p.raisedAt
});
