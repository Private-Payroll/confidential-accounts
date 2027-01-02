/**
 * Where a proposal stands, read from the chain and kept in plain text beside its sealed record. The approval count only
 * rises; whether it is enough is worked out on a signer's device, which can open the record.
 */
import type { LedgerStatus } from './ledger.js';
import type { ProposalStatus, SealedProposal } from './types.js';

/** What a withdrawal says when the ledger would not answer: a proposal never seen on the chain is not closed on a guess. */
export const CANNOT_ASK_THE_CHAIN =
  'this proposal has no record of being accepted on chain and the ledger did not answer, so ' +
  "cancelling it here could clear approvals the chain still holds. Read the account's " +
  'ledger status (GET /api/accounts/:id/ledger) and try again once it answers.';

/** Whether the chain holds a proposal open: `unknown` when the ledger did not answer. */
export type ChainHold = 'present' | 'absent' | 'unknown';

/**
 * Whether the chain holds this proposal open, from one read. A proposal already seen on the chain is `present` without
 * asking; when the ledger did not answer, the result is `unknown`, never `absent`.
 */
export const chainHoldsIt = (
  rec: Pick<SealedProposal, 'chainId' | 'raisedAt'>,
  status: LedgerStatus | null
): ChainHold => {
  if (rec.raisedAt) return 'present';
  if (status === null) return 'unknown';
  return status.openProposals.some((p) => p.id.toLowerCase() === rec.chainId.toLowerCase()) ? 'present' : 'absent';
};

/**
 * The record updated from one read of the chain: marked as seen at `now` the first time, and its count raised to the
 * chain's, never lowered. A record that is not open, or that the chain does not list, is returned unchanged.
 */
export const withTheChainsCount = (rec: SealedProposal, status: LedgerStatus | null, now: string): SealedProposal => {
  if (status === null || rec.status !== 'open') return rec;
  const open = status.openProposals.find((p) => p.id.toLowerCase() === rec.chainId.toLowerCase());
  if (open === undefined) return rec;
  const count = Math.max(rec.approvalCount, open.approvals);
  if (rec.raisedAt && count === rec.approvalCount) return rec;
  return { ...rec, raisedAt: rec.raisedAt ?? now, approvalCount: count };
};

/** A proposal as this service answers for it: only what is kept outside the envelope. */
export interface ProposalStanding {
  readonly id: string;
  readonly accountId: string;
  readonly chainId: string;
  readonly digest: string;
  readonly status: ProposalStatus;
  /** How many approvals the chain counts for this proposal, as last read. Never says whose. */
  readonly approvalCount: number;
  readonly createdAt: string;
  readonly txRef?: string;
  /**
   * When the chain was first seen to hold it. If absent, it was never confirmed; that does not mean it was never
   * raised.
   */
  readonly raisedAt?: string;
  readonly executedAt?: string;
}

/** The plain half of a proposal's record, and nothing from inside its envelope. */
export const standingOf = (rec: SealedProposal): ProposalStanding => ({
  id: rec.id,
  accountId: rec.accountId,
  chainId: rec.chainId,
  digest: rec.digest,
  status: rec.status,
  approvalCount: rec.approvalCount,
  createdAt: rec.createdAt,
  ...(rec.txRef === undefined ? {} : { txRef: rec.txRef }),
  ...(rec.raisedAt === undefined ? {} : { raisedAt: rec.raisedAt }),
  ...(rec.executedAt === undefined ? {} : { executedAt: rec.executedAt })
});
