/** The account's record of payments as the person's own wallet reads it, however many entries are asked. */
import type { AccountPaymentFacts } from 'midnight-identity/profile/records-key';
import { MOST_ENTRIES_ASKED } from 'midnight-identity/profile/request';

const sameList = (x: readonly string[], y: readonly string[]): boolean =>
  x.length === y.length && x.every((v, i) => v === y[i]);

const sameFacts = (a: AccountPaymentFacts, b: AccountPaymentFacts): boolean =>
  a.entries === b.entries &&
  sameList(a.payKeyCommitments, b.payKeyCommitments) &&
  sameList(a.payKeyLinks, b.payKeyLinks) &&
  sameList(a.payKeyWraps, b.payKeyWraps) &&
  sameList(a.openRounds, b.openRounds);

/**
 * The payment facts for `asked`, read `MOST_ENTRIES_ASKED` entries at a time, or null when nothing is asked.
 * @throws when a part does not read the account this one replaces, or answers from another state of the chain than the first
 */
export async function paymentsReadFor(
  payments: { readonly read: (entries: readonly string[]) => Promise<AccountPaymentFacts> },
  asked: readonly string[]
): Promise<AccountPaymentFacts | null> {
  const reads: AccountPaymentFacts[] = [];
  for (let at = 0; at < asked.length; at += MOST_ENTRIES_ASKED) {
    const read = await payments.read(asked.slice(at, at + MOST_ENTRIES_ASKED));
    if (!Array.isArray(read.heldBefore)) throw new Error('it did not read the account this one replaces');
    if (reads[0] !== undefined && !sameFacts(reads[0], read))
      throw new Error('the chain changed between the parts of one read');
    reads.push(read);
  }
  const first = reads[0];
  if (first === undefined) return null;
  return {
    ...first,
    held: reads.flatMap((r) => [...r.held]),
    heldBefore: reads.flatMap((r) => [...r.heldBefore])
  };
}
