/**
 * Two vaults and an account over a fake of the SDK's contract functions, on typed providers whose private-state store
 * files each entry under its contract's address, so a vault find that touched the store fails here as in the product.
 */
import { fileURLToPath } from 'node:url';

import { ChargedState, createConstructorContext, StateValue } from '@midnight-ntwrk/compact-runtime';
import { make, withCompiledFileAssets, withWitnesses } from '@midnightntwrk/compact-js/effect/CompiledContract';
import type { Ledger9ContractProviders } from '@midnightntwrk/midnight-js-contracts';
import {
  type ContractPrivateStates,
  createVerifierKey,
  type PrivateStateProvider,
  type VerifierKey
} from '@midnightntwrk/midnight-js-types';
import { Contract as Vault } from 'vaults-contracts/vault';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { providersAnswering } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { served } from 'vaults-core/testing/served-state.js';
import { beforeAll, vi } from 'vitest';

/** The vault contract as its generated code declares it, over no private state of its own. */
type VaultContract = Vault<object>;

type SigningKey = Parameters<PrivateStateProvider['setSigningKey']>[1];

/** What one test's fake call-interface builder recorded, carried on its providers so no state leaks between tests. */
interface Harness {
  interfaces: { contractAddress: string; privateStateId: unknown }[];
}

const noWitness = (): never => {
  throw new Error("the vault find's harness runs no circuit");
};

/** The compiled vault a find is handed; this world's fake call-interface builder never runs it. */
export const VAULT_COMPILED = make<VaultContract>('Vault', Vault).pipe(
  withWitnesses({ noteToSpend: noWitness, nonceSecret: noWitness }),
  withCompiledFileAssets(fileURLToPath(new URL('../../contracts/managed-vault', import.meta.url)))
);

/** This build's own vault state, made by its constructor so a fake vault carries a real ledger. */
let CANONICAL: StateValue | null = null;

beforeAll(async () => {
  const built = await new Vault<object>({ noteToSpend: noWitness, nonceSecret: noWitness }).initialState(
    createConstructorContext({}, '0'.repeat(64)),
    { bytes: new Uint8Array(32) }
  );
  CANONICAL = built.currentContractState.data.state;
});

const fieldsOf = (value: StateValue): StateValue[] =>
  value.type() === 'array' ? (value.asArray() ?? []).flatMap(fieldsOf) : [value];

/** This build's vault state, or a flat one carrying only the named fields of its ledger, in order. */
const stateOfSlots = (take: readonly number[] | undefined): ChargedState => {
  if (CANONICAL === null) {
    throw new Error(
      'this harness was asked for a vault state before the contract had stated its own ledger. ' +
        'Defaulting to a state with no ledger is the shape that made every fake unreadable.'
    );
  }
  if (take === undefined) return new ChargedState(CANONICAL);
  const every = fieldsOf(CANONICAL);
  let array = StateValue.newArray();
  for (const at of take) {
    const slot = every[at];
    if (slot === undefined) throw new Error(`this build's vault ledger has no field ${at}`);
    array = array.arrayPush(slot);
  }
  return new ChargedState(array);
};

/** A store that files private state under the contract it is opened for, and signing keys under the address given. */
const levelLikeProvider = () => {
  const store = new Map<string, object>();
  const signingKeys = new Map<string, SigningKey>();
  const trace: string[] = [];
  const forContract = (address: string): Partial<ContractPrivateStates<string, object>> => ({
    get: async (id: string) => {
      trace.push(`get ${address}:${id}`);
      return store.get(`${address}:${id}`) ?? null;
    },
    set: async (id: string, value: object) => {
      trace.push(`set ${address}:${id}`);
      store.set(`${address}:${id}`, value);
    }
  });
  return {
    store,
    signingKeys,
    trace,
    forContract,
    getSigningKey: async (address: string): Promise<SigningKey | null> => {
      trace.push(`getSigningKey ${address}`);
      return signingKeys.get(address) ?? null;
    },
    setSigningKey: async (address: string, key: SigningKey): Promise<void> => {
      trace.push(`setSigningKey ${address}`);
      signingKeys.set(address, key);
    }
  };
};

const harnessOf = (providers: unknown): Harness => {
  const h: unknown = typeof providers === 'object' && providers !== null ? Reflect.get(providers, '__harness') : null;
  if (typeof h !== 'object' || h === null || !Array.isArray(Reflect.get(h, 'interfaces'))) {
    throw new Error(
      'these fakes were handed providers carrying no harness. Defaulting to one would let ' +
        "one test's state leak into another, so this refuses instead."
    );
  }
  return { interfaces: Reflect.get(h, 'interfaces') };
};

/** A served contract state as the fake `verifyContractState` reads it. */
interface ServedOperations {
  deserialize(): { operation(id: string): { verifierKey?: Uint8Array } | undefined };
}

vi.doMock('@midnightntwrk/midnight-js-contracts', () => ({
  // Every requested key must be on the state and byte-identical, and every failure is named in one throw.
  verifyContractState: async (verifierKeys: [string, Uint8Array][], state: ServedOperations) => {
    const deserialized = state.deserialize();
    const bad = verifierKeys
      .filter(([id, local]) => {
        const op = deserialized.operation(id);
        if (!op) return true;
        return String(op.verifierKey) !== String(local);
      })
      .map(([id]) => id);
    if (bad.length > 0) {
      throw new Error(`Following operations: ${bad.join(', ')}, are undefined or have mismatched verifier keys`);
    }
  },

  createCircuitCallTxInterface: (
    providers: unknown,
    _compiled: unknown,
    contractAddress: string,
    privateStateId: unknown
  ) => {
    harnessOf(providers).interfaces.push({ contractAddress, privateStateId });
    return { payout: async () => ({ public: { txId: 'tx_pay' } }) };
  }
}));

export const ACCOUNT = 'ac'.repeat(32);
export const VAULT_A = 'a7'.repeat(32);
export const VAULT_B = 'b8'.repeat(32);

/** The verifier key this world holds for `circuit`. */
const KEY_OF = (circuit: string): VerifierKey => createVerifierKey(new TextEncoder().encode(`vk:${circuit}`));

/**
 * The world's typed providers over the fakes, and the private-state store they file into.
 * @param opts.chain what the chain holds, per address; defaults to both vaults, whole.
 * @param opts.corrupt a circuit whose key on the chain differs from ours.
 * @param opts.ledgerSlots the fields of this build's ledger the deployed vault carries, flat; defaults to the vault as built.
 * @returns the providers, carrying the harness the fakes record into, and their store.
 */
export const world = (
  opts: {
    chain?: Record<string, string[] | null>;
    corrupt?: string;
    ledgerSlots?: readonly number[];
  } = {}
): {
  providers: Ledger9ContractProviders<VaultContract> & { readonly __harness: Harness };
  provider: ReturnType<typeof levelLikeProvider>;
} => {
  const provider = levelLikeProvider();
  const chain = opts.chain ?? { [VAULT_A]: [...VAULT_CIRCUITS], [VAULT_B]: [...VAULT_CIRCUITS] };
  const __harness: Harness = { interfaces: [] };
  const typed = providersAnswering<VaultContract>({
    privateStateProvider: provider,
    zkConfigProvider: {
      getVerifierKeys: async (ids) => ids.map((id) => [id, KEY_OF(id)])
    },
    publicDataProvider: {
      queryContractState: async (address) => {
        // In the same trace as the store's reads, so a test sees which contract the find read.
        provider.trace.push(`query ${address}`);
        const ops = chain[address];
        if (!ops) return served(null);
        return served({
          operations: () => [...ops],
          operation: (id: string) =>
            ops.includes(id)
              ? { verifierKey: id === opts.corrupt ? new TextEncoder().encode('different') : KEY_OF(id) }
              : undefined,
          data: stateOfSlots(opts.ledgerSlots)
        });
      }
    }
  });
  return { providers: { ...typed, __harness }, provider };
};
