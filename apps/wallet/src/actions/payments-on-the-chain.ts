/** The account's record of payments and this seat's pay keys, read from the chain through this wallet's own indexer. */
import type { AccountPaymentFacts } from 'midnight-identity/profile/records-key';

import type { Hex } from '../../../../src/core/crypto.js';
import { accountPayKeyLinks } from '../../../../src/midnight/pay-key-commitment.js';
import { payKeysFromOwnWrap } from '../../../../src/midnight/pay-key-wraps.js';
import type { CompanyReach } from './company-reach.js';
import { StepRefused } from './definition.js';

type OnTheChain = Pick<CompanyReach, 'chain' | 'account' | 'label'>;

/**
 * The account's record of payments, read once: which of any entries it holds, and which pay keys are sealed to a leaf.
 * @throws StepRefused when this wallet's indexer cannot read it
 */
export async function paymentRecordOf(
  r: OnTheChain
): Promise<(entries: readonly string[], leaf?: string) => AccountPaymentFacts> {
  if (r.chain.payments === undefined) throw new Error("this wallet cannot read the account's record of payments.");
  const read = await r.chain.payments(r.account, r.label);
  if (typeof read !== 'function') throw new StepRefused(read);
  return read;
}

/** The account's record of payments as one reach reads it: off the chain at the first ask, then that same read. */
export function paymentRecordOnce(r: OnTheChain): () => ReturnType<typeof paymentRecordOf> {
  let read: ReturnType<typeof paymentRecordOf> | undefined;
  return () => (read ??= paymentRecordOf(r));
}

/**
 * Every chain epoch's pay key this seat reaches from its own wrap on the chain, oldest first (`payKeysFromOwnWrap`); none
 * where it opens no wrap of the newest.
 * @throws StepRefused when the chain cannot be read; PayKeyNotOnTheChain when its links do not lead back
 */
export const payKeysOnTheChainFor =
  (r: Pick<CompanyReach, 'paymentRecord' | 'leaf' | 'ownPayKey'>) => async (): Promise<readonly Hex[]> =>
    payKeysFromOwnWrap((await r.paymentRecord())([], r.leaf), r.ownPayKey, accountPayKeyLinks);
