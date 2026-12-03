/** A payment journal filed again from the chain carries each passed-over line whose spent notes are gone, as filed. */
import { describe, expect, it } from 'vitest';

import { newWrappingKeypair } from '../../../src/core/crypto.js';
import type { WireRecord } from '../../../src/midnight/sealed-record-wire.js';
import type { Note } from '../../../src/midnight/vault-notes.js';
import { openPool, sealPool } from '../../../src/midnight/vault-pool.js';
import { PassedOverStore } from './a-store-that-passed-over-versions.test-support.js';
import { fileThePoolTheChainHolds } from './deposit-on-device.js';

const VAULT = '0xa1';
const wrapping = newWrappingKeypair();
const me = { signerId: 'ada', wrappingSecret: wrapping.secret };
const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
const AT = '2026-10-16T09:00:00Z';
const coin = (nonce: string) => ({ nonce, token: '0x01', value: 5n });
const paid = (nonce: string) => ({ spent: coin(nonce), amount: 3n, attemptedAt: AT });
/** A landed line carrying fields this build does not read, on the line and on its coin. */
const landedWithMore = { spent: { ...coin('0x0b'), index: 4n }, amount: 3n, attemptedAt: AT, memo: 'kept' };
const spentNotRead = { spent: 'not a coin', amount: 1n, attemptedAt: AT };
/** The chain read `held` stands in for, failing at the third note asked about. */
const chainFailingAt0c = async (n: { nonce: string }) => {
  if (n.nonce === '0x0c') throw new Error('the chain did not answer');
  return false;
};

const aVault = async (believed: readonly unknown[], passed: readonly (readonly unknown[])[], pool?: Note[]) => {
  const payments = new PassedOverStore();
  payments.file(sealPool(VAULT, { attempts: believed }, await signers(), 1, 'payment-journal'), true);
  for (const [i, lines] of passed.entries())
    payments.file(sealPool(VAULT, { attempts: lines }, await signers(), 2 + i, 'payment-journal'), false);
  const notes = new PassedOverStore();
  if (pool !== undefined) {
    notes.file(sealPool(VAULT, { notes: pool }, await signers(), 1, 'pool'), true);
    notes.file(sealPool(VAULT, { notes: [] }, await signers(), 2, 'pool'), false);
  }
  const empty = new PassedOverStore();
  const records = (r: WireRecord) => (r === 'payment-journal' ? payments : r === 'pool' ? notes : empty);
  return { payments, records };
};

const attemptsIn = async (payments: PassedOverStore) => {
  const newest = await payments.get();
  return {
    version: newest?.version,
    attempts: openPool(newest!, me.signerId, me.wrappingSecret, { record: 'payment-journal' }).attempts
  };
};

describe('A PAYMENT JOURNAL FILED AGAIN FROM THE CHAIN', () => {
  it('CARRIES A LINE WHOSE SPENT NOTES DO NOT READ AS FILED, SAYS IT, AND READS ON TO A LANDED LINE AND ITS CHANGE', async () => {
    const { payments, records } = await aVault(
      [paid('0x0a')],
      [[paid('0x0a'), spentNotRead, landedWithMore]],
      [coin('0x0b')]
    );
    const held = async (n: { nonce: string }) => n.nonce !== '0x0b';
    const done = await fileThePoolTheChainHolds({ vault: VAULT, me, records, signers, held });
    expect(done.journals).toEqual(['payment-journal']);
    /* RED WHEN: the read ends at a line it cannot read, that line is not carried, or a carried line loses a field. */
    expect(await attemptsIn(payments)).toEqual({ version: 3, attempts: [paid('0x0a'), spentNotRead, landedWithMore] });
    /* RED WHEN: the line not judged goes unsaid, or the landed line never reaches the check of its change. */
    expect(done.said).toEqual([
      expect.stringMatching(/^version 2 of this vault's payment journal, .* spends notes that do not read/u),
      expect.stringMatching(/landed .* and kept 2 as change, which no pool this device can take holds/u)
    ]);
  });

  it('FILES EVERY BELIEVED LINE AS FILED, ONE THIS BUILD DOES NOT READ INCLUDED, AND EACH LANDED LINE ONCE', async () => {
    const newer = { written: 'by a later build' };
    const { payments, records } = await aVault(
      [newer, paid('0x0a')],
      [
        [paid('0x0a'), spentNotRead, landedWithMore],
        [paid('0x0a'), spentNotRead, landedWithMore]
      ]
    );
    const done = await fileThePoolTheChainHolds({ vault: VAULT, me, records, signers, held: async () => false });
    expect(done.journals).toEqual(['payment-journal']);
    /* RED WHEN: a believed line that does not read stops the re-file, or a line is carried twice. */
    expect(await attemptsIn(payments)).toEqual({
      version: 4,
      attempts: [newer, paid('0x0a'), spentNotRead, landedWithMore]
    });
  });

  it('CARRIES A LANDED LINE WHOSE STEP THIS BUILD DOES NOT READ, AS FILED, AND SAYS ITS CHANGE IS NOT CHECKED', async () => {
    const swap = { ...paid('0x0c'), step: 'swap' };
    const { payments, records } = await aVault([], [[swap]]);
    const done = await fileThePoolTheChainHolds({ vault: VAULT, me, records, signers, held: async () => false });
    /* RED WHEN: a line whose spent notes are all gone is dropped because the rest of it does not read. */
    expect(await attemptsIn(payments)).toEqual({ version: 3, attempts: [swap] });
    expect(done.said).toEqual([
      expect.stringMatching(/^version 2 of this vault's payment journal, .* not read in full/u)
    ]);
  });

  it('FILES NOTHING AGAIN WHEN THE CHAIN FAILS PARTWAY THROUGH THE PASSED-OVER LINES, AND A LATER READ FILES THEM ALL', async () => {
    const { payments, records } = await aVault([paid('0x0a')], [[paid('0x0b'), paid('0x0c')]]);
    const done = await fileThePoolTheChainHolds({ vault: VAULT, me, records, signers, held: chainFailingAt0c });
    /* RED WHEN: a read that stopped partway is filed as the payment journal, so no later read opens what it passed. */
    expect(await attemptsIn(payments)).toEqual({ version: 1, attempts: [paid('0x0a')] });
    expect([done.journals, done.said]).toEqual([[], [expect.stringMatching(/payment journal could not be .*answer/u)]]);
    const again = await fileThePoolTheChainHolds({ vault: VAULT, me, records, signers, held: async () => false });
    expect(again.journals).toEqual(['payment-journal']);
    expect(await attemptsIn(payments)).toEqual({ version: 3, attempts: [paid('0x0a'), paid('0x0b'), paid('0x0c')] });
  });

  it('FILES NEITHER THE JOURNAL NOR THE POOL WHEN THE CHAIN FAILS PARTWAY THROUGH THE PASSED-OVER LINES', async () => {
    const { payments, records } = await aVault([paid('0x0a')], [[paid('0x0b'), paid('0x0c')]], [coin('0x0d')]);
    /* RED WHEN: the pool is filed again with the change of only the lines read before the chain failed. */
    await expect(
      fileThePoolTheChainHolds({ vault: VAULT, me, records, signers, held: chainFailingAt0c })
    ).rejects.toThrow('the chain did not answer');
    expect([(await records('pool').get())?.version, (await payments.get())?.version]).toEqual([1, 1]);
  });
});
