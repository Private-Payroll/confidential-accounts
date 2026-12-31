/** What a builder made reaches the prover as Midnight.js takes it, and only a transaction comes back. */
import { describe, expect, it } from 'vitest';

import { provedTransaction } from './vault-proof-workers.js';

describe('A TRANSACTION A BUILDER MADE IS PROVED AS MIDNIGHT.JS TAKES IT', () => {
  it('a ledger transaction is sealed into an unproven handle, a handle goes as it is, and the proven handle comes back', async () => {
    const [{ LedgerTransaction }, L] = await Promise.all([
      import('@midnightntwrk/midnight-js-types'),
      import('@midnightntwrk/ledger-v9')
    ]);
    const raw = L.Transaction.fromParts('undeployed');
    const handed: unknown[] = [];
    const proven = LedgerTransaction.fromBytes('v9', 'Unproven', raw.serialize());
    const prover = {
      proveTx: async (tx: unknown) => {
        handed.push(tx);
        return proven;
      }
    };
    expect(await provedTransaction(prover, raw)).toBe(proven);
    const sealed = handed[0];
    /* RED WHEN: the SDK is handed the ledger's own object, which it refuses, or a handle of another stage or ledger. */
    if (!LedgerTransaction.isLedgerTransaction(sealed)) throw new Error('the prover was handed no sealed transaction');
    expect([sealed.era, sealed.stage]).toEqual(['v9', 'Unproven']);
    expect(sealed.serialize()).toEqual(raw.serialize());
    await provedTransaction(prover, proven);
    /* RED WHEN: a handle Midnight.js built is sealed again rather than handed on as it is. */
    expect(handed[1]).toBe(proven);
  });

  it('something that is not a transaction is refused before it is proved, and a proof that is not one is refused after', async () => {
    const asked: unknown[] = [];
    const prover = {
      proveTx: async (tx: unknown) => {
        asked.push(tx);
        return new Uint8Array([1]);
      }
    };
    /* RED WHEN: anything is handed to the prover that is not a transaction. */
    await expect(provedTransaction(prover, { notATransaction: true })).rejects.toThrow(
      /is not a transaction, so nothing was proved or sent/
    );
    expect(asked).toEqual([]);
    const { LedgerTransaction } = await import('@midnightntwrk/midnight-js-types');
    const L = await import('@midnightntwrk/ledger-v9');
    /* RED WHEN: an answer that is not a transaction is passed on as one, and bytes nobody proved are sent. */
    await expect(
      provedTransaction(prover, LedgerTransaction.seal('v9', 'Unproven', L.Transaction.fromParts('undeployed')))
    ).rejects.toThrow(/came back as something other than a transaction/);
  });
});
