/** A person the first round missed and a retry paid reads "paid" on their own payslips page: the receipt sealed at the leg's
 * raise answers for every attempt at that leg, held here against the compiled account contract. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import { answerPayslipAsk, type PayslipReaderDeps } from 'vaults-web-shared/payslip-worker-entry.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toHex } from '../../src/core/crypto.js';
import { paidMovementsIn, UndecodedLedgerField } from '../../src/midnight/ledger.js';
import { anAccountLedger } from '../../src/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { ledger as readLedger } from '../managed/contract/index.js';

afterEach(() => {
  vi.useRealTimers();
});

describe("a payment made by a retry reads as paid on its payee's page", () => {
  it('THE DEVICE\'S READ ANSWERS "CANNOT SAY" FOR A CONTRACT IT COULD NOT READ, NEVER "NOT RECORDED"', async () => {
    const INDEXER = { indexerUri: 'https://indexer.example/graphql', indexerWsUri: 'wss://indexer.example/graphql/ws' };
    const payment = (nonce: string) => ({
      paidTo: 'mn_shield-addr_test1x',
      token: '00'.repeat(32),
      amount: '1',
      nonce,
      blinding: '00'.repeat(32)
    });
    const ask = { id: 1, indexer: INDEXER, company: 'ab'.repeat(32), payments: [payment('cd'.repeat(32))] };
    /* A stand-in for the circuits: a payment's value is its nonce, so what is read is what is tested. */
    const byNonce = async (p: { nonce: string }) => p.nonce;
    type Decoder = Awaited<ReturnType<PayslipReaderDeps['readLedger']>>;
    const reading = (state: ContractState | null, decode: Decoder = readLedger): PayslipReaderDeps => ({
      sourceFor: async () => ({ queryContractState: async () => state }),
      readLedger: async () => decode,
      movementOf: byNonce
    });
    /* RED WHEN no state, a state that does not decode, or a missing set is read as nothing recorded. */
    expect((await answerPayslipAsk(reading(null), ask)).recorded).toBeNull();
    expect(
      (
        await answerPayslipAsk(
          reading(new ContractState(), () => {
            throw new Error('bad');
          }),
          ask
        )
      ).recorded
    ).toBeNull();
    expect(
      (
        await answerPayslipAsk(
          reading(new ContractState(), () => anAccountLedger()),
          ask
        )
      ).recorded
    ).toBeNull();
    expect(
      (
        await answerPayslipAsk(
          {
            sourceFor: async () => {
              throw new Error('the indexer is down');
            },
            readLedger: async () => readLedger,
            movementOf: byNonce
          },
          ask
        )
      ).recorded
    ).toBeNull();
    /* And a set that is there answers per value. */
    const set = anAccountLedger({ movements: { member: (v: Uint8Array) => toHex(v) === 'cd'.repeat(32) } });
    expect(
      (
        await answerPayslipAsk(
          reading(new ContractState(), () => set),
          ask
        )
      ).recorded
    ).toEqual([true]);
    expect(
      (
        await answerPayslipAsk(
          reading(new ContractState(), () => set),
          { ...ask, payments: [payment('ef'.repeat(32))] }
        )
      ).recorded
    ).toEqual([false]);
  });

  it('A PAYMENT SET THAT DID NOT DECODE REFUSES, RATHER THAN READING AS NOBODY PAID', () => {
    /* RED WHEN a missing set is repaired into an empty one. */
    expect(() => paidMovementsIn({})).toThrow(UndecodedLedgerField);
    expect(() => paidMovementsIn({ movements: 7 })).toThrow(UndecodedLedgerField);
    expect(paidMovementsIn({ movements: [new Uint8Array(32).fill(0xab)] })).toEqual(['ab'.repeat(32)]);
  });
});
