/** What a test's stand-in indexer and private-state store answer, in the shapes the SDK's providers use. */
import * as L from '@midnightntwrk/ledger-v9';
import {
  type ContractStateAndParametersRead,
  SerializedContractState,
  SerializedLedgerParameters,
  SerializedZswapChainState
} from '@midnightntwrk/midnight-js-types';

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

/** A private-state store the SDK opens per contract over a test's flat store; each opening is reported to `opened`. */
export const perContract = <S extends object>(store: S, opened: (address: string) => void = () => undefined) => ({
  ...store,
  forContract: (address: string) => {
    opened(address);
    return store;
  }
});
