/**
 * One account and two vaults over fakes of the SDK's contract functions that keep the real ones' private-state writes,
 * so a vault path that leaned on a shared address fails here as it would in the product.
 */
import { ChargedState, createConstructorContext, StateValue } from '@midnight-ntwrk/compact-runtime';
import { beforeAll, vi } from 'vitest';

import { served } from '../testing/served-state.js';

/** A signing key as the SDK stores it. */
interface Key {
  tag: string;
  value: string;
}

/** What a deploy was asked to do, as the fake `deployContract` records it. */
interface DeployCall {
  signingKey?: Key;
  args: { bytes: Uint8Array }[];
  privateStateId?: string;
  initialPrivateState?: unknown;
}

/** Everything one test's fakes record and answer, carried on its providers so no state leaks between tests. */
interface Harness {
  deployCalls: DeployCall[];
  interfaces: { contractAddress: string; privateStateId: unknown }[];
  nextAddress: string;
  deployedOps: string[];
  unprovenCalls: Record<string, unknown>[];
  submitted: unknown[];
  findDeployedContractCalls: unknown[];
  newCoins: unknown[];
  unprovenTx: unknown;
  initialPrivateState: unknown;
  submitStatus: { status: string; txId: string } | undefined;
  constructorThrows: string | undefined;
  constructorAddress: string;
  sampledSentinel: string;
  constructedState: () => unknown;
}

/** The slots of this build's own vault ledger, read off its constructor so a fake vault carries a real ledger. */
let CANONICAL: StateValue[] = [];
const ALL_SLOTS: readonly number[] = Array.from({ length: 15 }, (_, i) => i);

beforeAll(async () => {
  const { Contract } = await import('../../contracts/managed-vault/contract/index.js');
  const noWitness = (): never => {
    throw new Error('the vault find\x27s harness runs no circuit');
  };
  const built = await new Contract<object>({ noteToSpend: noWitness, nonceSecret: noWitness }).initialState(
    createConstructorContext({}, '0'.repeat(64)),
    { bytes: new Uint8Array(32) }
  );
  CANONICAL = built.currentContractState.data.state.asArray() ?? [];
});

/** A contract state carrying exactly the named slots of this build's ledger. */
const stateOfSlots = (take: readonly number[]): ChargedState => {
  if (CANONICAL.length === 0) {
    throw new Error(
      'this harness was asked for a vault state before the contract had stated its own ledger. ' +
        'Defaulting to a state with no ledger is the shape that made every fake unreadable.'
    );
  }
  let array = StateValue.newArray();
  for (const at of take) {
    const slot = CANONICAL[at];
    if (slot === undefined) throw new Error(`this build's vault ledger has no slot ${at}`);
    array = array.arrayPush(slot);
  }
  return new ChargedState(array);
};

/** The signing keys the fakes sample, so a test can tell "sampled" from "chosen". */
export const SAMPLED: Key[] = [];

/** A store that files private state under the last address it was given, refusing any access before one is set. */
const levelLikeProvider = () => {
  const store = new Map<string, unknown>();
  const signingKeys = new Map<string, unknown>();
  // The order of address-sets, reads and writes: the address must be set before anything touches the store.
  const trace: string[] = [];
  let contractAddress: string | null = null;
  const keyFor = (id: string): string => {
    if (contractAddress === null) {
      throw new Error('Contract address not set. Call setContractAddress() before accessing private state.');
    }
    return `${contractAddress}:${id}`;
  };
  return {
    store,
    signingKeys,
    trace,
    setContractAddress(address: string): void {
      contractAddress = address;
      trace.push(`address ${address}`);
    },
    async get(id: string): Promise<unknown> {
      const k = keyFor(id);
      trace.push(`get ${k}`);
      return store.get(k) ?? null;
    },
    async set(id: string, value: unknown): Promise<void> {
      const k = keyFor(id);
      trace.push(`set ${k}`);
      store.set(k, value);
    },
    // Keyed by the address it is given, never by the last address set, as the SDK's store does.
    async getSigningKey(address: string): Promise<unknown> {
      trace.push(`getSigningKey ${address}`);
      return signingKeys.get(address) ?? null;
    },
    async setSigningKey(address: string, key: unknown): Promise<void> {
      trace.push(`setSigningKey ${address}`);
      signingKeys.set(address, key);
    }
  };
};

/** The part of a test's providers the fakes read. */
interface Faked {
  __harness: Harness;
  privateStateProvider: ReturnType<typeof levelLikeProvider>;
}

const isFaked = (providers: unknown): providers is Faked =>
  typeof providers === 'object' && providers !== null && '__harness' in providers;

const fakedOf = (providers: unknown): Faked => {
  if (!isFaked(providers)) {
    throw new Error(
      'these fakes were handed providers carrying no harness. Defaulting to one would let ' +
        "one test's state leak into another, so this refuses instead."
    );
  }
  return providers;
};

/** A served contract state as the fake `verifyContractState` reads it. */
interface ServedOperations {
  deserialize(): { operation(id: string): { verifierKey?: Uint8Array } | undefined };
}

vi.doMock('@midnightntwrk/midnight-js-contracts', () => ({
  // The real one samples a key when none is passed, sets the address after submission, and writes private state
  // only when a privateStateId is given; a stub without those writes could not fail the way the product would.
  deployContract: async (providers: unknown, options: DeployCall) => {
    const { __harness: h, privateStateProvider } = fakedOf(providers);
    h.deployCalls.push(options);
    let signingKey = options.signingKey;
    if (!signingKey) {
      signingKey = { tag: 'schnorr', value: `sampled-${SAMPLED.length}` };
      SAMPLED.push(signingKey);
    }
    const contractAddress = h.nextAddress;
    privateStateProvider.setContractAddress(contractAddress);
    if ('privateStateId' in options) {
      await privateStateProvider.set(String(options.privateStateId), options.initialPrivateState);
    }
    await privateStateProvider.setSigningKey(contractAddress, signingKey);
    return {
      deployTxData: {
        public: {
          contractAddress,
          initialContractState: { operations: () => [...h.deployedOps] },
          txId: 'tx_vault_deploy'
        },
        private: { signingKey }
      },
      callTx: {}
    };
  },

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
    fakedOf(providers).__harness.interfaces.push({ contractAddress, privateStateId });
    return { payout: async () => ({ public: { txId: 'tx_pay' } }) };
  },

  // Neither the real createUnprovenDeployTx nor submitTx touches the signing-key slot, and these keep that absence;
  // the signing-key writers test reads the installed SDK to see that no writer reached them.
  createUnprovenDeployTx: async (providers: unknown, options: Record<string, unknown>) => {
    const h = fakedOf(providers).__harness;
    h.unprovenCalls.push(options);
    if (h.constructorThrows !== undefined) throw new Error(h.constructorThrows);
    // The constructor's address is not the address of the state the hand-built path deploys, and the key is the one
    // the runtime samples when none is passed: both are sentinels, so a path that reaches for either is seen.
    return {
      public: {
        contractAddress: h.constructorAddress,
        initialContractState: h.constructedState()
      },
      private: {
        signingKey: { tag: 'schnorr', value: h.sampledSentinel },
        unprovenTx: h.unprovenTx ?? {},
        newCoins: h.newCoins,
        initialPrivateState: h.initialPrivateState
      }
    };
  },

  submitTx: async (providers: unknown, options: { unprovenTx: unknown }) => {
    const h = fakedOf(providers).__harness;
    h.submitted.push(options.unprovenTx);
    return h.submitStatus ?? { status: 'SucceedEntirely', txId: 'tx_vault_handbuilt' };
  },

  // Recorded so a call to it is seen: it samples and stores a signing key when the store holds none, so no vault
  // path may reach it.
  findDeployedContract: async (providers: unknown, options: unknown) => {
    fakedOf(providers).__harness.findDeployedContractCalls.push(options);
    throw new Error(
      'findDeployedContract was called. It samples and stores a signing key under the ' +
        'address when the store holds none, and no vault path may reach it.'
    );
  }
}));

const { VAULT_CIRCUITS } = await import('./vault-contract.js');

export const ACCOUNT = 'ac'.repeat(32);
export const VAULT_A = 'a7'.repeat(32);
export const VAULT_B = 'b8'.repeat(32);

/** The verifier key this world holds for `circuit`. */
export const KEY_OF = (circuit: string): Uint8Array => new TextEncoder().encode(`vk:${circuit}`);

/** A single key chosen for a vault's maintenance, recorded as temporary. */
export const CHOSEN = {
  kind: 'single-key' as const,
  signingKey: { tag: 'schnorr', value: 'the-key-somebody-chose' },
  temporary: { fixedBy: 'the first deployment on a network that matters' }
};

/**
 * The world's providers over the fakes, and the private-state store they file into.
 * @param opts.chain what the chain holds, per address; defaults to both vaults, whole.
 * @param opts.keys the circuits whose verifier keys are on disk; defaults to every vault circuit.
 * @param opts.corrupt a circuit whose key on the chain differs from ours.
 * @param opts.ledgerSlots the slots of this build's ledger the deployed vault carries; defaults to all of them.
 * @param opts.nextAddress the address the next deploy lands at.
 * @param opts.deployedOps the operations the next deploy reports.
 * @returns the providers and their store.
 */
export const world = (
  opts: {
    chain?: Record<string, string[] | null>;
    keys?: string[];
    corrupt?: string;
    ledgerSlots?: readonly number[];
    nextAddress?: string;
    deployedOps?: string[];
  } = {}
) => {
  const provider = levelLikeProvider();
  const chain = opts.chain ?? { [VAULT_A]: [...VAULT_CIRCUITS], [VAULT_B]: [...VAULT_CIRCUITS] };
  const have = opts.keys ?? [...VAULT_CIRCUITS];
  const harness: Harness = {
    deployCalls: [],
    interfaces: [],
    nextAddress: opts.nextAddress ?? VAULT_B,
    deployedOps: opts.deployedOps ?? [...VAULT_CIRCUITS],
    unprovenCalls: [],
    submitted: [],
    findDeployedContractCalls: [],
    newCoins: [],
    unprovenTx: {},
    initialPrivateState: undefined,
    submitStatus: undefined,
    constructorThrows: undefined,
    constructorAddress: VAULT_A,
    // A sentinel, never a key: nothing in this repository carries key material.
    sampledSentinel: 'sentinel-sampled-by-the-runtime-never-ours',
    constructedState: () => {
      throw new Error(
        'this harness was not given a constructed vault state. handBuiltWorld() supplies ' +
          'one; defaulting to a plausible object is the defect this refuses.'
      );
    }
  };
  const providers = {
    __harness: harness,
    config: { networkId: 'the-network', ttlSeconds: 1800 },
    privateStateProvider: provider,
    zkConfigProvider: {
      getVerifierKeys: async (ids: string[]) =>
        ids.map((id): [string, Uint8Array] => {
          if (!have.includes(id)) {
            throw new Error(`Failed to find a verifier key for circuit '${id}'`);
          }
          return [id, KEY_OF(id)];
        })
    },
    publicDataProvider: {
      queryContractState: async (address: string) => {
        // In the same trace as the address-sets, so a test sees the vault's address set before the chain is read.
        provider.trace.push(`query ${address}`);
        const ops = chain[address];
        if (!ops) return served(null);
        return served({
          operations: () => [...ops],
          operation: (id: string) =>
            ops.includes(id)
              ? { verifierKey: id === opts.corrupt ? new TextEncoder().encode('different') : KEY_OF(id) }
              : undefined,
          data: stateOfSlots(opts.ledgerSlots ?? ALL_SLOTS)
        });
      }
    }
  };
  return { providers, provider };
};
