/** A deposit journal filed again from the chain carries a passed-over line only when the chain holds its coin. */
import { describe, expect, it } from 'vitest';

import { newWrappingKeypair } from '../../../src/core/crypto.js';
import type { WireRecord } from '../../../src/midnight/sealed-record-wire.js';
import { openPool, sealPool } from '../../../src/midnight/vault-pool.js';
import { PassedOverStore } from './a-store-that-passed-over-versions.test-support.js';
import { fileThePoolTheChainHolds } from './deposit-on-device.js';

const VAULT = '0xa1';
const wrapping = newWrappingKeypair();
const me = { signerId: 'ada', wrappingSecret: wrapping.secret };
const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
const line = (nonce: string) => ({ nonce, token: '0x01', value: 5n, attemptedAt: '2026-10-16T09:00:00Z' });

const aJournal = async (believed: readonly unknown[], passed: readonly unknown[]) => {
  const deposits = new PassedOverStore();
  deposits.file(sealPool(VAULT, { notes: believed }, await signers(), 1, 'deposit-journal'), true);
  deposits.file(sealPool(VAULT, { notes: passed }, await signers(), 2, 'deposit-journal'), false);
  const empty = new PassedOverStore();
  const records = (r: WireRecord) => (r === 'deposit-journal' ? deposits : empty);
  return { deposits, records };
};

describe('A DEPOSIT JOURNAL FILED AGAIN FROM THE CHAIN', () => {
  it('CARRIES EVERY LINE BELIEVED AND EACH PASSED-OVER LINE WHOSE COIN THE CHAIN HOLDS, EACH AS FILED', async () => {
    const { deposits, records } = await aJournal([line('0x0a')], [line('0x0a'), line('0x0b'), line('0x0c')]);
    const held = async (n: { nonce: string }) => n.nonce !== '0x0c';
    const done = await fileThePoolTheChainHolds({ vault: VAULT, me, records, signers, held });
    expect([done.journals, done.said]).toEqual([['deposit-journal'], []]);
    const newest = await deposits.get();
    expect(newest?.version).toBe(3);
    const page = openPool(newest!, me.signerId, me.wrappingSecret, { record: 'deposit-journal' });
    /* RED WHEN: a passed-over line the chain does not hold is carried, a line is carried twice, or one loses its time. */
    expect(page.notes).toEqual([line('0x0a'), line('0x0b')]);
  });

  it('IS NOT FILED, AND SAYS WHY, WHEN A PASSED-OVER LINE IS NOT A COIN', async () => {
    const { deposits, records } = await aJournal([line('0x0a')], [{ nonce: '0x0b', attemptedAt: 'x' }]);
    const done = await fileThePoolTheChainHolds({ vault: VAULT, me, records, signers, held: async () => true });
    expect(done.journals, 'RED WHEN: a journal is filed again over a line that is not a coin').toEqual([]);
    expect(done.said).toEqual([expect.stringMatching(/deposit journal could not be filed again from what the chain/u)]);
    expect((await deposits.get())?.version).toBe(1);
  });
});
