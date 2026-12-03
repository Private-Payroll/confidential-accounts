/** A payment line whose amount is not a whole amount is never read as a payment: the journal opens to a refusal. */
import { describe, expect, it } from 'vitest';

import { newWrappingKeypair } from '../core/crypto.js';
import { attemptsFromJournalVersions, JournalNotWhollyRead, PaymentJournalInStore } from './vault-journal.js';
import { MemorySealedPoolStore, type PoolSigner, sealPool } from './vault-pool.js';

const VAULT = 'c4'.repeat(32);
const GBP = 'aa'.repeat(32);
const KEYS = newWrappingKeypair();
const ADA: PoolSigner = { id: 'ada', wrappingPublicKey: KEYS.publicKey };
const OPENER = { id: 'ada', wrappingSecret: KEYS.secret };

const line = (nonce: string, amount: unknown) => ({
  spent: { nonce, token: GBP, value: 90n },
  amount,
  attemptedAt: '2026-09-16T00:00:00.000Z'
});

/** A payment journal filed once, holding one line whose amount is text beside one that reads. */
const aJournalWithATextAmount = async (): Promise<MemorySealedPoolStore> => {
  const store = new MemorySealedPoolStore();
  const attempts = [line('01'.repeat(32), '30'), line('02'.repeat(32), 30n)];
  await store.put(VAULT, sealPool(VAULT, { attempts }, [ADA], 1, 'payment-journal'));
  return store;
};

describe('A PAYMENT LINE IS READ ONLY WITH A WHOLE AMOUNT', () => {
  it('refuses the open by name, so no settlement reads the journal without the line', async () => {
    const store = await aJournalWithATextAmount();
    const journal = new PaymentJournalInStore(store, VAULT, OPENER, async () => [ADA]);
    /* RED WHEN: the journal opens with the line passed over, so a step that spent this note could be missed. */
    await expect(journal.open()).rejects.toThrow(JournalNotWhollyRead);
    await expect(journal.open()).rejects.toThrow("this vault's payment journal holds a line this build cannot read");
  });

  it('still journals a payment over the line, carrying it as filed', async () => {
    const store = await aJournalWithATextAmount();
    const another = { spent: { nonce: '03'.repeat(32), token: GBP, value: 90n }, amount: 10n, attemptedAt: 'now' };
    await new PaymentJournalInStore(store, VAULT, OPENER, async () => [ADA]).record(VAULT, another);
    const newest = (await store.versions(VAULT)).slice(-1);
    const read = attemptsFromJournalVersions({ deposits: [], payments: newest, opener: OPENER });
    /* RED WHEN: the append drops the line it cannot read, so a rebuild loses what it said. */
    expect(read.unread).toHaveLength(1);
    expect(read.payments.map((p) => p.spent.nonce)).toEqual(['02'.repeat(32), '03'.repeat(32)]);
  });

  it('says the line when the vault is rebuilt, and reads no payment from it', async () => {
    const store = await aJournalWithATextAmount();
    const read = attemptsFromJournalVersions({ deposits: [], payments: await store.versions(VAULT), opener: OPENER });
    /* RED WHEN: a line whose amount is text is read as a payment of that amount. */
    expect(read.payments).toEqual([{ spent: { nonce: '02'.repeat(32), token: GBP, value: 90n }, amount: 30n }]);
    expect(read.unread.map((u) => [u.record, u.version, u.why])).toEqual([
      [
        'payment-journal',
        1,
        'a payment journal line is not an attempt (the notes it spends and the amount), so it is not read'
      ]
    ]);
  });
});
