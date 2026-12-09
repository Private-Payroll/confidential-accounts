// @vitest-environment jsdom
/** A fee paid again that the network turns away stays held, run through the wallet SDK's own facade on the rehearsal chain. */
import { shieldedToken } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import type { FinalizedTx } from '@midnightntwrk/wallet-sdk';
import type { SubmissionService } from '@midnightntwrk/wallet-sdk/capabilities';
import { isAwaiting } from '@midnightntwrk/wallet-sdk/facade';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords } from 'midnight-identity';
import { describe, expect, it } from 'vitest';

import { messageOf } from '../../../../src/core/what-was-thrown.js';
import { refusedAtTheDoor } from '../../../../src/midnight/fee-payer-stand-ins.test-support.js';
import {
  finalisedHandleFor,
  NetworkRefused,
  type SponsorWallet,
  WalletFeeSponsor
} from '../../../../src/midnight/sponsor.js';
import { carriedBy } from './carried.js';
import { startRehearsal } from './rehearsal.js';

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const ours = identityFromWords(TEST_MNEMONIC);

const identifiersOf = (tx: unknown): string[] => {
  const carried = carriedBy(tx);
  const read = typeof carried === 'object' && carried !== null ? Reflect.get(carried, 'identifiers') : undefined;
  const ids: unknown = typeof read === 'function' ? Reflect.apply(read, carried, []) : [];
  return Array.isArray(ids) ? ids.filter((id: unknown): id is string => typeof id === 'string') : [];
};

describe('a fee the network turns away, on the wallet SDK facade', () => {
  /* RED WHEN: payroll releases a fee paid again that the wallet SDK keeps, or tells the person nothing was lost. */
  it('leaves the fee paid again held by the wallet SDK, and tells the person to wait for its deadline', async () => {
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
    const refusing: SubmissionService<FinalizedTx> = {
      submitTransaction: () => Promise.reject<never>(refusal),
      close: () => Promise.resolve()
    };
    const rehearsal = await startRehearsal(ours, 0, { submissionService: refusing });
    try {
      const { facade } = rehearsal;
      const ttl = new Date(rehearsal.now().getTime() + 30 * 60_000);
      const { shielded } = await facade.waitForSyncedState();
      const output = { type: shieldedToken().raw, receiverAddress: shielded.address, amount: 1_000n };
      const recipe = await facade.transferTransaction([{ type: 'shielded', outputs: [output] }], {
        ttl,
        payFees: false
      });
      const company = await facade.finalizeRecipe(recipe);
      const givenBack: unknown[] = [];
      const wallet: SponsorWallet = {
        handleOf: finalisedHandleFor(facade.adoptTransaction.bind(facade)),
        ledgerTransactionOf: carriedBy,
        balanceFinalizedTransaction: facade.balanceFinalizedTransaction.bind(facade),
        finalizeRecipe: facade.finalizeRecipe.bind(facade),
        submitTransaction: facade.submitTransaction.bind(facade),
        revert: (booking) => {
          givenBack.push(booking);
          return facade.revert(booking);
        },
        estimateFee: (tx, at) => facade.estimateTransactionFee(tx, { ttl: at }),
        paidFee: () => Promise.resolve(null),
        balances: () => Promise.resolve({ dust: 0n, night: 0n }),
        lifecycle: async () => (await facade.waitForSyncedState()).lifecycle
      };
      const sponsor = new WalletFeeSponsor(wallet, { perTransaction: 10n ** 18n });
      const refused = await sponsor.submit(await sponsor.addFeeAndFinalise(company, ttl)).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(NetworkRefused);
      expect(messageOf(refused)).toMatch(
        /stays held until the step's deadline passes in about \d+ minutes?, and the fee/u
      );
      expect(messageOf(refused)).not.toMatch(/nothing was lost/u);
      expect(givenBack).toEqual([]);
      const ids = identifiersOf(company);
      const { lifecycle } = await facade.waitForSyncedState();
      expect(ids.length).toBeGreaterThan(0);
      expect(
        lifecycle.filter((entry) => isAwaiting(entry) && entry.identifiers.some((id) => ids.includes(id)))
      ).toHaveLength(1);
    } finally {
      await rehearsal.stop();
    }
  }, 180_000);
});
