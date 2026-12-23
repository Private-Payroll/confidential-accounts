/**
 * `connect` binds a call's witnesses onto the compiled contract it hands the vault find, the one place compact-js reads them.
 */
import type { Contract as Vault } from 'vaults-contracts/vault';
import type * as VaultContractModule from 'vaults-core/midnight/vault-contract.js';
import { VaultLedger } from 'vaults-core/midnight/vault-ledger.js';
import type { NotePool } from 'vaults-core/midnight/vault-note-pool.js';
import { witnessesWithoutAPool } from 'vaults-core/midnight/vault-notes.js';
import { providersAnswering } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { describe, expect, it, vi } from 'vitest';

import { aSponsorRefusing } from '../testing/a-sponsor-refusing.js';
import { CFG } from '../testing/the-service-settings-a-test-hands.js';
import { UNBOUND_VAULT } from '../testing/the-unbound-vault.js';

type FindOptions = Parameters<typeof VaultContractModule.findDeployedVaultContract>[1];

const handedOver: FindOptions[] = [];

/** The find call at this place in the order, or the test fails naming which call never came. */
const callAt = (i: number) => {
  const call = handedOver[i];
  if (!call) throw new Error(`the vault find was never called a ${i + 1}${i ? 'nd' : 'st'} time`);
  return call;
};

/* Only the find is replaced, so the real `connect` runs and what it hands over can be read. */
vi.mock('vaults-core/midnight/vault-contract.js', async (importOriginal) => ({
  ...(await importOriginal<typeof VaultContractModule>()),
  findDeployedVaultContract: async (_providers: unknown, opts: FindOptions) => {
    handedOver.push(opts);
    return { callTx: {}, circuits: [] };
  }
}));

const VAULT_ARTEFACTS = new URL('../../contracts/managed-vault', import.meta.url).pathname;

const untouchedPool: NotePool = {
  load: async () => Promise.reject(new Error('connecting must not load the pool')),
  save: async () => Promise.reject(new Error('connecting must not save the pool')),
  create: async () => Promise.reject(new Error('connecting must not create a pool'))
};

/* compact-js keeps its context under a symbol it does not export, so it is found by its `witnesses` field. */
const witnessesCarriedBy = (compiled: unknown): unknown => {
  if (typeof compiled !== 'object' || compiled === null) return undefined;
  for (const sym of Object.getOwnPropertySymbols(compiled)) {
    const context: unknown = Reflect.get(compiled, sym);
    if (context && typeof context === 'object' && 'witnesses' in context) return context.witnesses;
  }
  return undefined;
};

const aVaultLedger = () =>
  new VaultLedger(
    CFG,
    aSponsorRefusing('connecting pays no fee'),
    async () => providersAnswering<Vault<unknown>>(),
    UNBOUND_VAULT,
    untouchedPool,
    VAULT_ARTEFACTS
  );

describe('connect() binds the witnesses where the SDK reads them', () => {
  it('hands the vault find a compiled contract CARRYING our witnesses', async () => {
    handedOver.length = 0;
    const witnesses = witnessesWithoutAPool();

    await aVaultLedger()['connect']('addr_vault', witnesses);

    expect(handedOver).toHaveLength(1);
    const given = callAt(0).compiledContract;

    /* RED WHEN the witnesses are set on what the find returns instead of on the compiled contract it is given. */
    expect(witnessesCarriedBy(given)).toBe(witnesses);
    /* RED WHEN the bare compiled contract is handed over, as an assignment that never reaches compact-js leaves it. */
    expect(given).not.toBe(UNBOUND_VAULT);
    /* RED WHEN the bare compiled contract is mutated, so one call's witnesses leak into the next. */
    expect(witnessesCarriedBy(UNBOUND_VAULT)).not.toBe(witnesses);
    expect(callAt(0).contractAddress).toBe('addr_vault');
  });

  it('binds them PER CALL, so two calls cannot share one set', async () => {
    handedOver.length = 0;
    const ledger = aVaultLedger();

    const first = witnessesWithoutAPool();
    const second = witnessesWithoutAPool();
    await ledger['connect']('addr_vault', first);
    await ledger['connect']('addr_vault', second);

    /* RED WHEN the witnesses are bound once and reused, so the second call carries the first call's set. */
    expect(witnessesCarriedBy(callAt(0).compiledContract)).toBe(first);
    expect(witnessesCarriedBy(callAt(1).compiledContract)).toBe(second);
  });
});
