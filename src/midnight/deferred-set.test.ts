/** The deployed-set check moves with `deferral.ts`: kept circuits' and plug-ins' verifier keys match byte for byte, and
 * every fixture but two records of real deployments is derived from its lists. */
import type { ProvableCircuitId } from '@midnightntwrk/compact-js/effect/Contract';
import { createVerifierKey, type VerifierKey } from '@midnightntwrk/midnight-js-types';
import accountInfo from 'vaults-contracts/account/contract-info.json';
import { type AccountContract, compiledAccountContract } from 'vaults-core/midnight/compiled-account.js';
import {
  ACCOUNT_CIRCUIT_TABLE,
  CREATION_STEPS,
  DEPLOYED_CIRCUITS,
  FIRST_STEP_CIRCUITS,
  isDeployedCircuit,
  PLUGIN_CIRCUITS,
  SECOND_STEP_CIRCUITS
} from 'vaults-core/midnight/deferral.js';
import type { PrivateStateAnswer } from 'vaults-core/midnight/governed-call.js';
import { accountProvidersAnswering } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { served, testAddress } from 'vaults-core/testing/served-state.js';
import { describe, expect, it, vi } from 'vitest';

/** A deterministic per-circuit verifier key, distinct per name. */
const keyFor = (name: string): Uint8Array => new TextEncoder().encode(`vk:${name}`);

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

type CircuitId = ProvableCircuitId<AccountContract>;

interface DeployedOperations {
  operation(name: string): { verifierKey: Uint8Array } | undefined;
}

/** A fake deployed contract state carrying exactly `names`, keyed by `keyFor`. */
const stateWith = (names: readonly string[], overrides: Record<string, Uint8Array> = {}): DeployedOperations => {
  const ops = new Map(names.map((n) => [n, { verifierKey: overrides[n] ?? keyFor(n) }]));
  return { operation: (n) => ops.get(n) };
};

const isDeployedOperations = (v: unknown): v is DeployedOperations =>
  typeof v === 'object' && v !== null && typeof Reflect.get(v, 'operation') === 'function';

const providersFor = (state: DeployedOperations | null) => {
  const getVerifierKeys = vi.fn(async (ids: CircuitId[]) =>
    ids.map((id): [CircuitId, VerifierKey] => [id, createVerifierKey(keyFor(id))])
  );
  return {
    providers: accountProvidersAnswering({
      publicDataProvider: { queryContractState: vi.fn(async () => served(state)) },
      zkConfigProvider: { getVerifierKeys }
    }),
    getVerifierKeys
  };
};

/* The SDK's check, mirrored rather than stubbed: every requested circuit present with an identical key, every
   failure named in one throw, so the stand-in fails the way the product would. */
vi.doMock('@midnightntwrk/midnight-js-contracts', () => ({
  verifyContractState: async (verifierKeys: [string, Uint8Array][], servedState: { deserialize(): unknown }) => {
    const state = servedState.deserialize();
    if (!isDeployedOperations(state)) throw new Error('the stand-in served something that is not a contract state');
    const bad = verifierKeys
      .filter(([name, key]) => {
        const op = state.operation(name);
        return !op || !bytesEqual(op.verifierKey, key);
      })
      .map(([name]) => name);
    if (bad.length > 0) {
      throw new Error(`Following operations: ${bad.join(', ')}, are undefined or have mismatched verifier keys`);
    }
  },
  createCircuitCallTxInterface: () => ({ __callTx: true })
}));

const find = async (state: DeployedOperations | null, privateStateId: PrivateStateAnswer = 'a-key:acct') => {
  const { findDeployedPartialContract } = await import('vaults-core/midnight/partial-contract.js');
  const { providers, getVerifierKeys } = providersFor(state);
  const call = findDeployedPartialContract(providers, {
    compiledContract: await compiledAccountContract('contracts/managed'),
    contractAddress: testAddress(1),
    privateStateId
  });
  return { call, getVerifierKeys };
};

describe('the deployed list: what a company is created with, and its plug-ins apart', () => {
  it('deploys vaultGovernance, because a vault with no retirement has no ending', () => {
    /* The vault contract calls `account.vaultGovernance(...)`: a list leaving it out leaves vaults that can never be retired. */
    expect(DEPLOYED_CIRCUITS).toContain('vaultGovernance');
    expect(isDeployedCircuit('vaultGovernance')).toBe(true);
  });

  it('treats a removed circuit as absent', () => {
    /* A name the contract lacks is never deployed, and `execute`, still on a live deployment, must never read as callable. */
    for (const shed of ['credit', 'attestSolvency', 'execute']) {
      expect(isDeployedCircuit(shed)).toBe(false);
    }
  });

  it('deploys the three circuits the vault system needs', () => {
    for (const needed of ['adopt', 'recordPaymentFromVault', 'setVaultThreshold']) {
      expect(DEPLOYED_CIRCUITS).toContain(needed);
      expect(isDeployedCircuit(needed)).toBe(true);
    }
  });

  it('names every circuit the compiled account proves exactly once, in one creation step or as a plug-in', () => {
    const provable = accountInfo.circuits.filter((c) => c.proof).map((c) => c.name);
    /* RED WHEN: a circuit the compiler declares has no row, so which step brings it and who proves it is nobody's answer. */
    expect(Object.keys(ACCOUNT_CIRCUIT_TABLE).sort()).toEqual([...provable].sort());
    const placed = [...CREATION_STEPS.flat(), ...PLUGIN_CIRCUITS];
    /* RED WHEN: a circuit is in two steps, or in a step and among the plug-ins, or in none. */
    expect([...placed].sort()).toEqual([...provable].sort());
    expect(new Set(placed).size).toBe(placed.length);
  });

  it('never deploys a plug-in: the super admins insert them later', () => {
    /* RED WHEN a grant circuit is put in a creation step, so every company is created able to run grants. */
    for (const plugin of PLUGIN_CIRCUITS) expect(isDeployedCircuit(plugin)).toBe(false);
  });
});

describe('findDeployedPartialContract: the deployment must be exactly the deployed set', () => {
  it('accepts the deployment that carries exactly the deployed set', async () => {
    const { call, getVerifierKeys } = await find(stateWith([...DEPLOYED_CIRCUITS]));
    await expect(call).resolves.toMatchObject({ callTx: { __callTx: true } });
    // The kept-set comparison is driven by the LIST, not by a copied array.
    expect(getVerifierKeys).toHaveBeenCalledWith([...DEPLOYED_CIRCUITS]);
  });

  it('accepts a company whose super admins turned its plug-ins on, and checks their keys too', async () => {
    const { call, getVerifierKeys } = await find(stateWith([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS]));
    /* RED WHEN a device refuses a company holding its plug-ins, or calls them without checking their keys. */
    await expect(call).resolves.toMatchObject({ callTx: { __callTx: true } });
    expect(getVerifierKeys).toHaveBeenCalledWith([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS]);
  });

  it('refuses a company holding one plug-in without the others, naming the ones it lacks', async () => {
    const first = PLUGIN_CIRCUITS[0]!;
    const rest = PLUGIN_CIRCUITS.slice(1);
    const { call } = await find(stateWith([...DEPLOYED_CIRCUITS, first]));
    /* RED WHEN a company with only part of the plug-ins is called as if it held none or all. */
    await expect(call).rejects.toThrow(new RegExp(`${rest.join(', ')}, are undefined or have mismatched`));
  });

  it("refuses a plug-in whose key is not this build's", async () => {
    const first = PLUGIN_CIRCUITS[0]!;
    const swapped = keyFor('something else');
    const { call } = await find(stateWith([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS], { [first]: swapped }));
    /* RED WHEN a plug-in's key goes unchecked once plug-ins are on. */
    await expect(call).rejects.toThrow(new RegExp(`${first}.*undefined or have mismatched`));
  });

  it('refuses the live stagenet shape, because it is missing vaultGovernance', async () => {
    /* A record of a chain, the live account at `90ebef16...`, so it never moves with the source. Only the missing
       `vaultGovernance` refuses it: the extras `credit` and `execute` are not checked by name. */
    const live = [
      'adopt',
      'amendSigner',
      'approve',
      'cancel',
      'closeDeadProposal',
      'credit',
      'execute',
      'propose',
      'recordPayment',
      'setThreshold',
      'setVaultThreshold'
    ];
    const { call } = await find(stateWith(live));
    await expect(call).rejects.toThrow(/vaultGovernance.*undefined or have mismatched/);
  });
});

describe('findDeployedPartialContract: the kept circuits must match byte-for-byte', () => {
  it('refuses an older eleven-circuit deployment instead of silently accepting it', async () => {
    /* A record of the older deployment at 93ac...9d8: it lacks circuits this client requires and carries ones the
       contract no longer has, so accepting it would prove against operations nobody chose. */
    const oldEleven = [
      'addSigner',
      'approve',
      'attestSolvency',
      'cancel',
      'closeDeadProposal',
      'credit',
      'execute',
      'propose',
      'proposeRun',
      'removeSigner',
      'setThreshold'
    ];
    const { call } = await find(stateWith(oldEleven));
    await expect(call).rejects.toThrow(/undefined or have mismatched verifier keys/);
  });

  it.each([...FIRST_STEP_CIRCUITS])('refuses a deployment missing the kept circuit "%s"', async (kept) => {
    const { call } = await find(stateWith(DEPLOYED_CIRCUITS.filter((n) => n !== kept)));
    await expect(call).rejects.toThrow(new RegExp(`${kept}.*undefined or have mismatched`));
  });

  it.each([...SECOND_STEP_CIRCUITS])(
    'refuses an account whose creation did not finish, missing "%s", and says so by name',
    async (inserted) => {
      const { call } = await find(stateWith(DEPLOYED_CIRCUITS.filter((n) => n !== inserted)));
      /* RED WHEN a half-created account is reported as a key mismatch, or accepted. */
      await expect(call).rejects.toThrow(new RegExp(`creation was not finished: it does not carry ${inserted}`));
    }
  );

  it('refuses a deployment whose kept key differs by one byte', async () => {
    const first = DEPLOYED_CIRCUITS[0]!;
    const tampered = keyFor(first).slice();
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    const { call } = await find(stateWith([...DEPLOYED_CIRCUITS], { [first]: tampered }));
    await expect(call).rejects.toThrow(/undefined or have mismatched verifier keys/);
  });

  it('refuses an address with no contract at all', async () => {
    const { call } = await find(null);
    await expect(call).rejects.toThrow(/no contract is deployed/);
  });
});
