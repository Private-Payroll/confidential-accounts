/** The copies of the company's pay keys a page hands the person's wallet with one question, so none is asked of it later. */
import {
  type KeyCheckHandedIn,
  MOST_COPIES,
  MOST_KEY_CHECKS,
  type PayKeyCopyHandedIn
} from 'midnight-identity/profile/request';
import { isSealedKey } from 'vaults-core/midnight/on-chain-seal.js';
import type { DirectoryFiling, PayKeyCopy } from 'vaults-core/midnight/seat-directory.js';

/** The seats the directory's entries give the filing key `mine`; none where the page does not know its own seat yet. */
const seatsFiledUnder = (filings: readonly DirectoryFiling[], mine: string | null): ReadonlySet<string> =>
  new Set(
    filings.flatMap((f) => {
      const statement = f?.change?.kind === 'claim' ? f.change.entry?.statement : undefined;
      return mine !== null && statement?.signingKey?.toLowerCase() === mine.toLowerCase()
        ? [statement.seat.toLowerCase()]
        : [];
    })
  );

/**
 * The sealed copies in the changes of the company's key, newest change first: this seat's own where the directory names a
 * seat of the filing key `mine`, else every seat's, since only the wallet can say which is its own.
 * @param first copies to hand in before the others, as the read that asks names them
 */
export const payKeyCopiesIn = (
  filings: readonly DirectoryFiling[],
  mine: string | null,
  first: readonly PayKeyCopy[] = []
): readonly PayKeyCopyHandedIn[] => {
  const own = seatsFiledUnder(filings, mine);
  const changes = filings
    .flatMap((f) => (f?.change?.kind === 'rotate' ? [f.change] : []))
    .sort((a, b) => b.epoch - a.epoch);
  const copies = [
    ...first,
    ...changes.flatMap((c) => c.wraps ?? []).filter((w) => own.size === 0 || own.has(w.seat.toLowerCase()))
  ];
  /* One copy the wallet cannot read, or the same one twice, would have it refuse the whole question. */
  const asked = new Map(copies.filter((c) => isSealedKey(c.sealed)).map((c) => [c.sealed, c.seat] as const));
  return [...asked].slice(0, MOST_COPIES).map(([sealed, seat]) => ({ seat, sealed }));
};

/** What one question hands the wallet to open every key the company changed to: a seat's sealed copies, and the checks its
 * served copy is known by where it was seated after a change. */
export interface NewerKeysAsked {
  readonly payKeyCopies: readonly PayKeyCopyHandedIn[];
  readonly keyChecks: readonly KeyCheckHandedIn[];
}

/** Everything the changes of the company's key hold for the seat of the filing key `mine` (`payKeyCopiesIn`). */
export const newerKeysIn = (filings: readonly DirectoryFiling[], mine: string | null): NewerKeysAsked => ({
  payKeyCopies: payKeyCopiesIn(filings, mine),
  keyChecks: filings
    .flatMap((f) => (f?.change?.kind === 'rotate' ? [{ epoch: f.change.epoch, check: f.change.keyCheck }] : []))
    .sort((a, b) => b.epoch - a.epoch)
    .slice(0, MOST_KEY_CHECKS)
});
