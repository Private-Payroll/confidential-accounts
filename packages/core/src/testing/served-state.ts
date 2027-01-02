/** What a test's stand-in indexer and private-state store answer, in the shapes the SDK's providers use. */
import * as L from '@midnightntwrk/ledger-v9';
import {
  type ContractStateAndParametersRead,
  type PublicDataProvider,
  SerializedContractState,
  SerializedLedgerParameters,
  SerializedZswapChainState
} from '@midnightntwrk/midnight-js-types';
import { z } from 'zod';

import type { IndexerSocket } from '../midnight/note-index.js';

/** The runtime version node 2.1.300 writes into each block of a ledger 9 network, which the SDK reads to pick the ledger. */
export const V9_HEAD = 2_001_300;

/** The transaction settings a test's provider bundle carries, as `midnightProviders` builds them. */
export const TEST_SETTINGS = { networkId: 'undeployed', ttlSeconds: 1800 } as const;

/** A contract address in the form the SDK accepts: 32 bytes of hex, distinct per `n`. */
export const testAddress = (n: number): string => n.toString(16).padStart(64, '0');

const initialParameters = (): SerializedLedgerParameters<'v9'> =>
  SerializedLedgerParameters.fromBytes('v9', L.LedgerParameters.initialParameters().serialize());

/** `state` as the indexer serves it: decoding it answers `state` itself, whatever it is; no state is served as null. */
export const served = (state: unknown): ContractStateAndParametersRead | null => {
  if (state === null || state === undefined) return null;
  const serialize = (): Uint8Array => {
    const own: unknown = typeof state === 'object' ? Reflect.get(state, 'serialize') : undefined;
    return typeof own === 'function' ? Reflect.apply(own, state, []) : new Uint8Array();
  };
  /* The SDK's own value is frozen and decodes only real bytes, so its two readers are answered in front of it. */
  const contractState = new Proxy(SerializedContractState.fromBytes('v9', new L.ContractState().serialize()), {
    get: (target, key) =>
      key === 'deserialize' ? () => state : key === 'serialize' ? serialize : Reflect.get(target, key)
  });
  return { protocolVersion: 0, contractState, ledgerParameters: initialParameters() };
};

/** A contract's state as the indexer serves it for one block, from the bytes the ledger wrote, each decoded by the SDK. */
export const servedBytes = (contract: Uint8Array) => ({
  protocolVersion: V9_HEAD,
  contractState: SerializedContractState.fromBytes('v9', contract),
  zswapChainState: SerializedZswapChainState.fromBytes('v9', new L.ZswapChainState().serialize()),
  ledgerParameters: initialParameters()
});

/** What a test holds of a chain: a contract's state now, its deploy's, and an account's at the block of that deploy. */
export interface StatesHeld {
  now?(address: string): { serialize(): Uint8Array } | null | undefined;
  deploy?(address: string): { serialize(): Uint8Array } | null | undefined;
  whenDeployed?(address: string, account: string): { serialize(): Uint8Array } | null | undefined;
}

/** The indexer's reader over those states, each served as its bytes, and which block holds a deploy: named by its contract. */
export const readsServing = (held: StatesHeld) =>
  [
    {
      queryContractState: async (address, at) => {
        const deployed = at?.type === 'blockHash' ? at.blockHash : null;
        const state =
          deployed === null
            ? held.now?.(address)
            : deployed === address
              ? held.deploy?.(address)
              : held.whenDeployed?.(deployed, address);
        return state === null || state === undefined ? null : servedBytes(state.serialize());
      }
    } satisfies Pick<PublicDataProvider, 'queryContractState'>,
    async (address: string): Promise<string> => address
  ] as const;

/** One action the chain took on a contract, with the state the contract had after the block it is in. */
export interface ActionTaken {
  readonly kind: 'ContractDeploy' | 'ContractCall' | 'ContractUpdate';
  readonly height: number;
  readonly state: { serialize(): Uint8Array };
  /** A transaction that failed: it changed nothing. An indexer may leave it out; it is served here to test that it is skipped. */
  readonly failed?: true;
}

/** What a test's chain did to each contract, oldest first, by address. */
export type ChainOfActions = Readonly<Record<string, readonly ActionTaken[]>>;

/* What a subscriber says, as far as this reads it. */
const asked = z.object({
  type: z.string(),
  payload: z.object({ variables: z.object({ a: z.string() }).optional() }).optional()
});

const blockAt = (height: number): string => height.toString(16).padStart(64, '0');
const heightOf = (blockHash: string): number => Number.parseInt(blockHash, 16);

/**
 * The indexer's reader over a chain, each state served as its bytes. Its reads of a deploy answer as the indexer's do: for a
 * contract whose newest action is an update, that update's own state and block, never the deploy's.
 */
export const readerOver = (
  chain: () => ChainOfActions
): Pick<PublicDataProvider, 'queryContractState' | 'queryDeployContractState' | 'watchForDeployTxData'> => {
  const taken = (address: string) => (chain()[address] ?? []).filter((a) => a.failed === undefined);
  const saidToBeTheDeploy = (address: string) => {
    const newest = taken(address).at(-1);
    return newest?.kind === 'ContractCall' ? taken(address)[0] : newest;
  };
  return {
    queryContractState: async (address, at) => {
      const height = at?.type === 'blockHash' ? heightOf(at.blockHash) : Number.POSITIVE_INFINITY;
      const last = taken(address)
        .filter((a) => a.height <= height)
        .at(-1);
      return last === undefined ? null : servedBytes(last.state.serialize());
    },
    queryDeployContractState: async (address) => {
      const said = saidToBeTheDeploy(address);
      return said === undefined ? null : servedBytes(said.state.serialize());
    },
    watchForDeployTxData: async (address) => {
      const at: Partial<Awaited<ReturnType<PublicDataProvider['watchForDeployTxData']>>> = {
        blockHash: blockAt(saidToBeTheDeploy(address)?.height ?? 0)
      };
      return Object.assign(Object.create(null), at);
    }
  };
};

/** The indexer's subscription over the same chain: every action on the address asked, oldest first, as it lists them. */
export const socketOver =
  (chain: () => ChainOfActions) =>
  (_url: string, _protocol: string): IndexerSocket => {
    const socket: IndexerSocket = {
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      close: () => undefined,
      send: (sent) => {
        const said = asked.parse(JSON.parse(sent));
        const say = (m: object) => socket.onmessage?.({ data: JSON.stringify(m) });
        if (said.type === 'connection_init') say({ type: 'connection_ack' });
        for (const a of chain()[said.payload?.variables?.a ?? ''] ?? []) {
          const transaction = {
            block: { hash: blockAt(a.height) },
            transactionResult: { status: a.failed === true ? 'FAILURE' : 'SUCCESS' }
          };
          say({ type: 'next', payload: { data: { contractActions: { __typename: a.kind, transaction } } } });
        }
      }
    };
    queueMicrotask(() => socket.onopen?.({}));
    return socket;
  };

/** A private-state store the SDK opens per contract over a test's flat store; each opening is reported to `opened`. */
export const perContract = <S extends object>(store: S, opened: (address: string) => void = () => undefined) => ({
  ...store,
  forContract: (address: string) => {
    opened(address);
    return store;
  }
});
