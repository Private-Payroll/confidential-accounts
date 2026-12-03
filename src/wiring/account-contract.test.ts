/** Which contract an account's reads go to: its own record or a handover, never an address it was not given. */
import { describe, expect, it } from 'vitest';

import {
  ContractBook,
  contractBookOver,
  contractForAccount,
  type RecordedContract,
  recordedContractOf
} from './account-contract.js';

// Fabricated on purpose: only well formed and different from each other.
const REAL = '11111111222222223333333344444444555555556666666677777777aaaabbbb';
const ANOTHER = '99999999222222223333333344444444555555556666666677777777aaaabbbb';

const onChain = (address: string | null): RecordedContract => ({ address, source: 'chain', wiring: 'chain' });

describe('an account resolves to its own contract and to nothing else', () => {
  // RED WHEN answered from anything but this account's own record (a deployment address, a constant, a first-account fallback).
  it("answers with the address on the account's own record", () => {
    expect(contractForAccount('acc_1', onChain(REAL), 'chain')).toBe(REAL);
  });

  // RED WHEN an account with no recorded address is given any fallback at all.
  it('answers with nothing for an account nobody has opened, and invents no address', () => {
    expect(contractForAccount('acc_never_opened', null, 'chain')).toBeNull();
    expect(contractForAccount('acc_no_address', onChain(null), 'chain')).toBeNull();
    expect(contractForAccount('acc_blank', onChain('   '), 'chain')).toBeNull();
  });

  // RED WHEN a record's address is read without the source and the ledger that vouch for it, or a missing one is invented.
  it("reads the address off an account's record with the two facts that vouch for it", () => {
    expect(recordedContractOf({ contractAddress: REAL, addressSource: 'chain', wiring: 'chain' })).toEqual(
      onChain(REAL)
    );
    expect(recordedContractOf({})).toEqual({ address: null, source: null, wiring: null });
  });

  // RED WHEN the book over a store reads anything but that store's record of the account asked for.
  it("reads each account's contract from the store's own record of it", async () => {
    const store = {
      getAccount: async (id: string) =>
        id === 'acc_1' ? { contractAddress: REAL, addressSource: 'chain' as const, wiring: 'chain' as const } : null
    };
    const book = contractBookOver(store, 'chain');
    await expect(book.lookUp('acc_1')).resolves.toBe(REAL);
    await expect(book.lookUp('acc_2')).resolves.toBeNull();
  });

  // RED WHEN the rule caches, or resolves from anything two accounts share.
  it('two accounts resolve to two different contracts', () => {
    expect(contractForAccount('acc_1', onChain(REAL), 'chain')).toBe(REAL);
    expect(contractForAccount('acc_2', onChain(ANOTHER), 'chain')).toBe(ANOTHER);
    expect(contractForAccount('acc_1', onChain(REAL), 'chain')).toBe(REAL);
  });

  // RED WHEN the source check is dropped, or an absent source is read as a chain's.
  it('refuses an address no chain assigned', () => {
    expect(() => contractForAccount('acc_1', { address: REAL, source: 'simulated', wiring: 'chain' }, 'chain')).toThrow(
      /no chain assigned/
    );
  });

  it('refuses an address whose provenance nothing noted, rather than assuming a chain', () => {
    expect(() => contractForAccount('acc_1', { address: REAL, source: null, wiring: 'chain' }, 'chain')).toThrow(
      /no chain assigned/
    );
  });

  // RED WHEN the running ledger is not compared, or an absent marker is read as this one.
  it('refuses a record written by a different ledger', () => {
    expect(() => contractForAccount('acc_1', { address: REAL, source: 'chain', wiring: 'simulated' }, 'chain')).toThrow(
      /recorded by a simulated/
    );
  });

  it('refuses a record no ledger marked', () => {
    expect(() => contractForAccount('acc_1', { address: REAL, source: 'chain', wiring: null }, 'chain')).toThrow(
      /ledger nothing noted/
    );
  });

  // RED WHEN a refusal names a thing to run or a setting to type, or not the account.
  it('every refusal names a state and not a thing to type', () => {
    const refused: readonly RecordedContract[] = [
      { address: REAL, source: 'simulated', wiring: 'chain' },
      { address: REAL, source: 'chain', wiring: 'simulated' }
    ];
    for (const bad of refused) {
      const said = (() => {
        try {
          contractForAccount('acc_1', bad, 'chain');
          return 'it did not refuse';
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      })();
      expect(said).not.toMatch(/\.command|npm run|[A-Z]{3,}_[A-Z_]+=|set the /);
      expect(said).toContain('acc_1');
    }
  });
});

describe('the book holds an address between a deploy returning and the account being filed', () => {
  // RED WHEN `record` stops holding, or `lookUp` reads only the durable record.
  it('answers with an address handed over moments ago, before any record exists', async () => {
    const book = new ContractBook(async () => null, 'chain');
    expect(await book.lookUp('acc_1')).toBeNull();
    await book.record('acc_1', REAL);
    expect(await book.lookUp('acc_1')).toBe(REAL);
  });

  // RED WHEN the handover is read first, or not dropped once the record answers.
  it('the durable record wins the moment there is one, and the handover is dropped', async () => {
    let filed: RecordedContract | null = null;
    const book = new ContractBook(async () => filed, 'chain');

    await book.record('acc_1', ANOTHER);
    expect(await book.lookUp('acc_1')).toBe(ANOTHER);

    filed = onChain(REAL);
    expect(await book.lookUp('acc_1')).toBe(REAL);

    filed = null;
    expect(await book.lookUp('acc_1')).toBeNull();
  });

  // RED WHEN a handover for one account answers for another.
  it('a handover answers for one account only', async () => {
    const book = new ContractBook(async () => null, 'chain');
    await book.record('acc_1', REAL);
    expect(await book.lookUp('acc_2')).toBeNull();
  });

  // RED WHEN a refusal is swallowed, or propagates without dropping the handover.
  it('a record that cannot be vouched for refuses, and no handover rescues it', async () => {
    let filed: RecordedContract | null = { address: REAL, source: 'simulated', wiring: 'chain' };
    const book = new ContractBook(async () => filed, 'chain');
    await book.record('acc_1', ANOTHER);
    await expect(book.lookUp('acc_1')).rejects.toThrow(/no chain assigned/);

    filed = null;
    expect(await book.lookUp('acc_1'), 'the handover survived a refusal').toBeNull();
  });

  // RED WHEN a read of the durable record that fails drops the address a deploy just handed over.
  it('a read that fails keeps the handover, and the next read answers with it', async () => {
    let reads = 0;
    const book = new ContractBook(async () => {
      reads += 1;
      if (reads === 1) throw new Error('the database did not answer');
      return null;
    }, 'chain');
    await book.record('acc_1', REAL);
    await expect(book.lookUp('acc_1')).rejects.toThrow(/did not answer/);
    expect(await book.lookUp('acc_1')).toBe(REAL);
  });
});
