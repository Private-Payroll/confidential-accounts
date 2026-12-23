/** What is read off a wallet the library built, whose shape this repository does not own: a reading that is missing or strange
 * says so, and is never taken as caught up, as a sync or as an address. */
import { describe, expect, it } from 'vitest';

import {
  dustIndexerHttpOf,
  dustMovedFrom,
  dustProgressKnown,
  dustProgressOf,
  recordsProjections,
  saveWalletState
} from './dust-wallet.js';

describe('whether a wallet says how far behind it is', () => {
  it('does when it can be asked, or names a highest index above zero', () => {
    for (const known of [
      { isCompleteWithin: () => false },
      { isStrictlyComplete: () => false },
      { highestRelevantIndex: 1n },
      { highestIndex: 7 },
      { highestTransactionId: '9' }
    ])
      expect(dustProgressKnown(known)).toBe(true);
  });

  it('does not when it names none, or zero, which means unknown', () => {
    // RED WHEN: a highest index of zero reads as a position, so a wait on it ends at once.
    for (const unknown of [
      null,
      undefined,
      {},
      { highestRelevantIndex: 0n },
      { highestIndex: 0, highestTransactionId: 4n }
    ])
      expect(dustProgressKnown(unknown)).toBe(false);
  });
});

describe('where the DUST progress is and which block it began at', () => {
  it('is read from the wallet state first, then beside it', () => {
    const [inside, beside] = [{ highestIndex: 5n }, { highestIndex: 6 }];
    expect(dustProgressOf({ dust: { state: { progress: inside }, progress: beside } })).toBe(inside);
    expect(dustProgressOf({ dust: { progress: beside } })).toBe(beside);
    for (const none of [null, {}, { dust: null }]) expect(dustProgressOf(none)).toBeUndefined();
  });

  it('is the block of the last pass, and the first block when it cannot be read', () => {
    expect(dustMovedFrom({ dust: { progress: { highestIndex: 6 } } })).toBe(6n);
    // RED WHEN: a height that is no number throws, and the run that was about to wait stops instead.
    for (const none of [null, {}, { dust: { progress: { highestIndex: 'nowhere' } } }])
      expect(dustMovedFrom(none)).toBe(0n);
  });
});

describe('which indexer a DUST wallet reads', () => {
  const wallet = (indexerHttpUrl: unknown) =>
    new (class {
      static readonly configuration = { indexerClientConnection: { indexerHttpUrl } };
    })();

  it('is the one its class was configured with', () => {
    expect(dustIndexerHttpOf(wallet('https://i/graphql'))).toBe('https://i/graphql');
  });

  it('is none when the class names no address', () => {
    // RED WHEN: an empty address is handed on, and the height is asked of nowhere.
    for (const none of [null, {}, wallet(''), wallet(undefined), wallet(4)]) expect(dustIndexerHttpOf(none)).toBeNull();
  });
});

describe('what is saved for the next run', () => {
  it('takes only a snapshot that says it was made by projections', () => {
    expect(recordsProjections('{"syncKind":"projections"}')).toBe(true);
    // RED WHEN: a snapshot of an unfinished first pass is kept, and the next run replays every event.
    for (const other of ['{"syncKind":"events"}', '{}', 'null', '', 'not JSON'])
      expect(recordsProjections(other)).toBe(false);
  });

  it('is nothing, without a word, when a wallet holds no state to write', async () => {
    const throws = { serializeState: () => Promise.reject(new Error('not started')) };
    for (const none of [null, {}, { wallet: {} }, { wallet: { dust: throws, shielded: throws } }])
      await expect(saveWalletState(none, 'ab', 'a-network', '/nowhere-that-exists')).resolves.toBeNull();
  });
});
