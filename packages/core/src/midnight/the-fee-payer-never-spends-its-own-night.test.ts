/** The fee payer names the kinds it balances: the wallet SDK balances every kind when none is named, its NIGHT too. */
import { Intent, Transaction } from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import { type SponsorWallet, WalletFeeSponsor } from './sponsor.js';

/** A stand-in taken as the wallet SDK's own type, which only the SDK can build. */
function asA<T>(standIn: unknown): T;
function asA(standIn: unknown): unknown {
  return standIn;
}

/** What a balance spent, by kind, as the wallet SDK decides it: every kind, unless the options name some. */
const kindsBalanced = (options: unknown): string[] => {
  const named: unknown = Reflect.get(Object(options), 'tokenKindsToBalance');
  return Array.isArray(named) ? named.map(String) : ['dust', 'shielded', 'unshielded'];
};

/** A finalised transaction with one intent and no DUST spends, which the fee ceiling reads as costing nothing. */
const finalised = () =>
  Transaction.fromParts('undeployed', undefined, undefined, Intent.new(new Date(Date.now() + 60_000))).bind();

const handle = { serialize: () => new Uint8Array([1]), stage: 'Finalized' };

describe('who pays which leg of a company transaction', () => {
  it('the fee payer balances DUST only, so its public NIGHT never pays for a company', async () => {
    const spent: string[][] = [];
    const wallet = asA<SponsorWallet>({
      handleOf: () => handle,
      ledgerTransactionOf: (tx: unknown) => tx,
      balanceFinalizedTransaction: async (_tx: unknown, options: unknown) => {
        spent.push(kindsBalanced(options));
        return { type: 'FINALIZED_TRANSACTION' };
      },
      finalizeRecipe: async () => finalised(),
      revert: async () => undefined,
      estimateFee: async () => 1n,
      paidFee: async () => 1n,
      balances: async () => ({ dust: 10n, night: 10n })
    });
    await new WalletFeeSponsor(wallet, { perTransaction: 1_000n }).addFeeToHandBack(finalised(), new Date());
    // RED WHEN the fee payer's balance stops naming its kinds where the SDK reads them, and so balances them all.
    expect(spent).toEqual([['dust']]);
  });
});

describe('what the fee payer hands its wallet', () => {
  it('adopts a company transaction by its bytes, and refuses anything that is not one', async () => {
    const { finalisedHandleFor } = await import('./sponsor.js');
    const adopted: [number[], string][] = [];
    const handleFor = finalisedHandleFor(
      asA((bytes: Uint8Array, stage: string) => {
        adopted.push([[...bytes], stage]);
        return { adopted: true };
      })
    );
    expect(handleFor({ serialize: () => Uint8Array.of(7) })).toEqual({ adopted: true });
    // RED WHEN the transaction's bytes are not what the wallet is asked to adopt, or not as a finalised one.
    expect(adopted).toEqual([[[7], 'Finalized']]);
    // RED WHEN something that is not a transaction reaches the wallet: nothing is paid and nothing is sent.
    expect(() => handleFor({ tx: 1 })).toThrow(/not a finalised transaction, so no fee was paid and nothing was sent/);
  });
});
