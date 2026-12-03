/** A deposit slot named by a journal line this build cannot read is taken: that line may be a live claim on it. */
import { describe, expect, it } from 'vitest';

import { newWrappingKeypair } from '../core/crypto.js';
import { depositNonceAt, depositNonceKeyFor, DepositSlotTaken } from './deposit-nonce.js';
import { DepositJournalInStore, JournalNotWhollyRead } from './vault-journal.js';
import { MemorySealedPoolStore, type PoolSigner, sealPool } from './vault-pool.js';

const VAULT = 'c4'.repeat(32);
const KEY = depositNonceKeyFor(new Uint8Array(32).fill(0x31), VAULT);
const MONEY = { token: 'aa'.repeat(32), value: 70n };
const KEYS = newWrappingKeypair();
const ADA: PoolSigner = { id: 'ada', wrappingPublicKey: KEYS.publicKey };
const OPENER = { id: 'ada', wrappingSecret: KEYS.secret };

/** A deposit journal whose one line claims slot 1 of the same coin but carries no time, so it does not read. */
const aJournalWithAnUnreadClaim = async (): Promise<DepositJournalInStore> => {
  const store = new MemorySealedPoolStore();
  const notes = [{ nonce: depositNonceAt(KEY, MONEY, 1), ...MONEY }];
  await store.put(VAULT, sealPool(VAULT, { notes }, [ADA], 1, 'deposit-journal'));
  return new DepositJournalInStore(store, VAULT, OPENER, async () => [ADA], KEY);
};

describe('A DEPOSIT SLOT IS NOT HANDED OUT OVER A LINE THAT DOES NOT READ', () => {
  it('counts the slot the unread line names as taken, and claims the next', async () => {
    const journal = await aJournalWithAnUnreadClaim();
    /* RED WHEN: the unread line is passed over and the same slot, so the same coin, is claimed a second time. */
    await expect(journal.claim(VAULT, MONEY, 1, '2026-11-30T00:00:00.000Z')).rejects.toThrow(DepositSlotTaken);
    /* RED WHEN: an unread line stops every deposit, not only the one its slot would make. */
    const next = await journal.claim(VAULT, MONEY, 2, '2026-11-30T00:00:00.000Z');
    expect(next.coin).toEqual({ nonce: depositNonceAt(KEY, MONEY, 2), ...MONEY });
  });

  it('opens to a refusal by name while the line does not read', async () => {
    const journal = await aJournalWithAnUnreadClaim();
    /* RED WHEN: the journal opens as if the unread line were not there. */
    await expect(journal.open()).rejects.toThrow(JournalNotWhollyRead);
  });
});
