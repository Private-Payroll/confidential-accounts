/**
 * How the vault client hands midnight-js the payee's encryption mapping, pinned against the real SDK and the real compiled
 * vault: on a transaction context in first position, never as a trailing argument, which is one argument too many.
 */
import { withContractScopedTransaction } from '@midnightntwrk/midnight-js-contracts';
import type { Contract as Vault } from 'vaults-contracts/vault';
import { arityFrom, assertArity, forgetArities } from 'vaults-core/midnight/circuit-arity.js';
import type { MidnightConfig } from 'vaults-core/midnight/ledger.js';
import { planCall } from 'vaults-core/midnight/vault-call-plan.js';
import type * as VaultContractModule from 'vaults-core/midnight/vault-contract.js';
import { VaultLedger } from 'vaults-core/midnight/vault-ledger.js';
import type { NotePool } from 'vaults-core/midnight/vault-note-pool.js';
import { providersAnswering } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { V9_HEAD } from 'vaults-core/testing/served-state.js';
import { describe, expect, it, vi } from 'vitest';

import { aSponsorRefusing } from '../testing/a-sponsor-refusing.js';
import { UNBOUND_VAULT } from '../testing/the-unbound-vault.js';

/** What the deployed vault's circuit was handed, in order, by the one call a test makes. */
const received: unknown[] = [];

/* Only the find is replaced, so the real `connect`, `submit` and scope run and the circuit sees what they hand it. */
vi.mock('vaults-core/midnight/vault-contract.js', async (importOriginal) => ({
  ...(await importOriginal<typeof VaultContractModule>()),
  findDeployedVaultContract: async () => ({
    callTx: {
      deposit: async (...raw: unknown[]) => {
        received.push(...raw);
        return {};
      }
    },
    circuits: []
  })
}));

const VAULT_ARTEFACTS = new URL('../../contracts/managed-vault', import.meta.url).pathname;
const ACCOUNT_ARTEFACTS = new URL('../../contracts/managed', import.meta.url).pathname;

const COIN = 'aa'.repeat(32);
const ENC = 'bb'.repeat(32);

/** Providers on a ledger 9 network that answer nothing else, so a scope runs its function and then finds no call to submit. */
const ledger9 = () =>
  providersAnswering<Vault<unknown>>({ publicDataProvider: { queryLatestProtocolVersion: async () => V9_HEAD } });

/** The client reads only the network from its settings; the services named here are never reached. */
const SETTINGS: MidnightConfig = {
  indexerUrl: 'http://indexer',
  indexerWsUrl: 'ws://indexer',
  proverUrl: 'http://prover',
  nodeUrl: 'http://node',
  zkConfigPath: VAULT_ARTEFACTS,
  networkId: 'preview',
  privateStateId: 'vault-call-convention'
};

/** A pool that holds nothing and takes no write, since a call reads the pool before it builds. */
const anEmptyPool: NotePool = {
  load: async (vault) => ({ notes: [], readAt: { vault, version: 1 } }),
  save: async () => Promise.reject(new Error('a call convention test must not save the pool')),
  create: async () => Promise.reject(new Error('a call convention test must not create a pool'))
};

/** A vault client over the real scope, whose `scopedCall` a test may call directly. */
class AVaultLedger extends VaultLedger {
  constructor() {
    super(
      SETTINGS,
      aSponsorRefusing('the call convention pays no fee'),
      async () => ledger9(),
      UNBOUND_VAULT,
      anEmptyPool,
      VAULT_ARTEFACTS
    );
  }

  scoped(...args: Parameters<VaultLedger['scopedCall']>): Promise<unknown> {
    return this.scopedCall(...args);
  }
}

const mappingsReaderOn = (u: unknown): unknown =>
  typeof u === 'object' && u !== null ? Reflect.get(u, 'getAdditionalMappings') : undefined;

describe('the mapping travels on the transaction context — against the real SDK', () => {
  it('the scope hands back exactly the map we gave it, through getAdditionalMappings()', async () => {
    const mappings = new Map([[COIN, ENC]]);
    const seen: { isMethod?: boolean; mappings?: ReadonlyMap<string, string> } = {};

    /* RED WHEN the real submit path is not reached: the scope refuses at its end because the function made no call. */
    await expect(
      withContractScopedTransaction(
        ledger9(),
        async (txCtx) => {
          seen.isMethod = typeof txCtx.getAdditionalMappings === 'function';
          seen.mappings = txCtx.getAdditionalMappings();
        },
        { additionalCoinEncPublicKeyMappings: mappings }
      )
    ).rejects.toThrow(/No calls were submitted/);

    expect(seen.isMethod).toBe(true);
    expect(seen.mappings).toBe(mappings);
    expect([...mappings.entries()]).toEqual([[COIN, ENC]]);
  });

  it('a context built with no mappings hands back undefined, not an empty map', async () => {
    const seen: { mappings?: ReadonlyMap<string, string> | 'unset' } = { mappings: 'unset' };
    await expect(
      withContractScopedTransaction(ledger9(), async (txCtx) => {
        seen.mappings = txCtx.getAdditionalMappings();
      })
    ).rejects.toThrow(/No calls were submitted/);
    /* Which is why `planCall` always builds a map, so whether a build is refused never depends on a caller's branch. */
    expect(seen.mappings).toBeUndefined();
  });
});

describe("arity, against the vault's own compiled ABI", () => {
  it('payout declares six arguments, the run and its further note among them, and deposit three: the coin, the sender and the reference', () => {
    forgetArities();
    expect(arityFrom(VAULT_ARTEFACTS)('payout')).toBe(6);
    /* RED WHEN a client still passes a blinding: the circuit derives it, so one more argument is refused by the ABI. */
    expect(arityFrom(VAULT_ARTEFACTS)('deposit')).toBe(3);
    expect(arityFrom(VAULT_ARTEFACTS)('splitNote')).toBe(3);
    expect(arityFrom(VAULT_ARTEFACTS)('retire')).toBe(2);
  });

  /* An options object appended to the arguments is one more. */
  it("REFUSES A SEVENTH ARGUMENT, and twelve, because the vault's payout takes six", () => {
    expect(() => assertArity(arityFrom(VAULT_ARTEFACTS), 'payout', 7)).toThrow(
      /circuit "payout" takes 6 argument\(s\), got 7/
    );
    expect(() => assertArity(arityFrom(VAULT_ARTEFACTS), 'payout', 12)).toThrow(
      /circuit "payout" takes 6 argument\(s\), got 12/
    );
  });

  it('accepts six', () => {
    expect(() => assertArity(arityFrom(VAULT_ARTEFACTS), 'payout', 6)).not.toThrow();
  });

  it("reads the VAULT's ABI and not the account's, which declares different circuits", () => {
    /* A guard pointed at the account's artefacts would be confidently wrong, so the path is a constructor argument. */
    expect(arityFrom(ACCOUNT_ARTEFACTS)('payout')).toBeNull();
    expect(arityFrom(VAULT_ARTEFACTS)('payout')).toBe(6);
  });

  it('says nothing rather than guessing about a circuit it cannot find', () => {
    expect(arityFrom(VAULT_ARTEFACTS)('nosuchcircuit')).toBeNull();
    expect(() => assertArity(arityFrom(VAULT_ARTEFACTS), 'nosuchcircuit', 99)).not.toThrow();
  });

  it('an unreadable path disables the guard rather than breaking the call', () => {
    expect(arityFrom('/no/such/place')('payout')).toBeNull();
  });
});

describe('THE CLIENT ITSELF, driven through the real scope with no seam overridden', () => {
  it('hands the circuit a real transaction context FIRST, then exactly the arguments', async () => {
    received.length = 0;
    const coin = { nonce: new Uint8Array(32), color: new Uint8Array(32).fill(0xaa), value: 1n };

    /* RED WHEN the scope is not the real one: it refuses at its end because nothing real was submitted. */
    await expect(
      new AVaultLedger()['call']('ab'.repeat(32), 'deposit', [coin, 1n, new Uint8Array(32)])
    ).rejects.toThrow(/No calls were submitted/);

    /* RED WHEN the first thing the circuit receives is not a context carrying the one method midnight-js reads. */
    expect(typeof mappingsReaderOn(received[0])).toBe('function');
    /* RED WHEN anything follows the coin, the sender and the reference. */
    expect(received).toHaveLength(4);
  });
});

describe('THE TWO SEAMS THE FIX ITSELF LIVES ON, driven for real', () => {
  /* The witness half is `vault-witness-binding.test.ts`'s, which needs a module mock of the find this file uses differently. */
  it("the REAL scopedCall carries the payee mapping to the circuit's context", async () => {
    const seen: { mappings?: unknown; args?: unknown[] } = {};
    const plan = planCall('payout', ['arg'], { [COIN]: ENC });

    /* RED WHEN the real submit path is not reached: the scope refuses at its end because nothing was submitted. */
    await expect(
      new AVaultLedger().scoped(async (txCtx: unknown, ...args: unknown[]) => {
        const read = mappingsReaderOn(txCtx);
        seen.mappings = typeof read === 'function' ? Reflect.apply(read, txCtx, []) : undefined;
        seen.args = args;
        return {};
      }, plan)
    ).rejects.toThrow(/No calls were submitted/);

    expect(seen.args).toEqual(['arg']);
    expect(seen.mappings).toBeInstanceOf(Map);
    expect(seen.mappings instanceof Map ? [...seen.mappings.entries()] : []).toEqual([[COIN, ENC]]);
  });
});

describe('the plan a call is made from', () => {
  it('keeps the circuit arguments and nothing else', () => {
    const plan = planCall('payout', [1, 2, 3], { [COIN]: ENC });
    expect(plan.args).toEqual([1, 2, 3]);
    expect([...plan.mappings.entries()]).toEqual([[COIN, ENC]]);
  });

  it('always has a map, so no call is assembled by a path that has none', () => {
    expect(planCall('deposit', [1, 2]).mappings.size).toBe(0);
  });

  it('copies the arguments, so a caller mutating its array cannot change the call', () => {
    const args: unknown[] = [1, 2];
    const plan = planCall('deposit', args);
    args.push(3);
    expect(plan.args).toEqual([1, 2]);
  });
});
