/** Builds one contract call or deploy with Midnight.js from the states the page read, for the network the ask names. */
import type * as CompactRuntime from '@midnight-ntwrk/compact-runtime';
import type { ContractModuleProvider } from '@midnight-ntwrk/compact-runtime';
import type * as Ledger from '@midnightntwrk/ledger-v9';
import type * as MidnightContracts from '@midnightntwrk/midnight-js-contracts';
import type * as MidnightTypes from '@midnightntwrk/midnight-js-types';
import type { MidnightConfig, PublicDataProvider, PublicStatesRead } from '@midnightntwrk/midnight-js-types';
import { CONTRACT_NAMES } from 'vaults-contracts/contract-names';

import { type AccountAtTheBlock, type ContractCalls, SPENDS_NO_COIN } from './contract-calls.js';

/* Types only: the worker hands every module in, so importing this file starts no WebAssembly. */
type BuildCall = typeof MidnightContracts.createUnprovenCallTxFromInitialStates;
type AnyCompiledContract = Parameters<BuildCall>[1]['compiledContract'];
type CrossContract = NonNullable<Parameters<BuildCall>[3]>;
type CallMade = Awaited<ReturnType<BuildCall>>['private'];
type BuildDeploy = typeof MidnightContracts.createUnprovenDeployTxFromVerifierKeys;
type DeployMade = Awaited<ReturnType<BuildDeploy>>;

/** Midnight.js's two builders, by what this file hands them and reads of their answers. */
interface MidnightBuilders {
  createUnprovenCallTxFromInitialStates(
    ...asked: Parameters<BuildCall>
  ): Promise<{ private: Pick<CallMade, 'unprovenTx' | 'nextZswapLocalState' | 'nextPrivateState'> }>;
  createUnprovenDeployTxFromVerifierKeys(...asked: Parameters<BuildDeploy>): Promise<{
    public: Pick<DeployMade['public'], 'contractAddress' | 'initialContractState'>;
    private: Pick<DeployMade['private'], 'unprovenTx' | 'newCoins'>;
  }>;
}

/** What the calls are built with: Midnight.js's builders and serialized states, the ledger, and the two readers of this build. */
export interface CallMakers {
  readonly contracts: MidnightBuilders;
  readonly types: Pick<
    typeof MidnightTypes,
    'SerializedContractState' | 'SerializedLedgerParameters' | 'SerializedZswapChainState'
  >;
  readonly ledger: Pick<typeof Ledger, 'Transaction' | 'ZswapChainState' | 'sampleSigningKey'>;
  /** The contract runtime's state, which a deploy's starting state is read with. */
  readonly ContractState: typeof CompactRuntime.ContractState;
  /** The settings of a network, from the one network record. */
  readonly settingsFor: (network: string) => MidnightConfig;
  /** The company account's compiled module, for that one address and no other. */
  readonly accountModuleFor: (address: string) => ContractModuleProvider;
}

const NAMES: readonly unknown[] = CONTRACT_NAMES;

/* A compiled contract's type is fixed to its own circuits, so Midnight.js's options take no union of the three: one is told
 * by the name it was compiled under. */
const isCompiled = (contract: unknown): contract is AnyCompiledContract =>
  typeof contract === 'object' && contract !== null && 'tag' in contract && NAMES.includes(contract.tag);

const compiledOf = (contract: unknown): AnyCompiledContract => {
  if (isCompiled(contract)) return contract;
  throw new Error('this call names no compiled contract, so it is not built.');
};

/** The commitment tree a call is built on: the chain's, or an empty one only where the call says it spends no coin. */
const treeFor = (m: CallMakers, zswap: unknown): Uint8Array => {
  if (zswap === SPENDS_NO_COIN) return new m.ledger.ZswapChainState().serialize();
  if (zswap instanceof Uint8Array) return zswap;
  throw new Error(
    "this call names neither the chain's commitment tree nor that it spends no coin, so it is not built."
  );
};

const notOffered = (): never => {
  throw new Error(
    "a call reads the company account at the vault's own block and nothing else, and this asked for more."
  );
};

/**
 * The company account a vault circuit calls, answered at the vault's own block and for no other contract or block. The
 * account spends no coin, so its commitment tree is empty.
 */
const callingTheAccount = (m: CallMakers, account: AccountAtTheBlock, parameters: Uint8Array): CrossContract => {
  const address = account.address.toLowerCase();
  const served: PublicStatesRead = {
    /* The block's protocol version, which building a call does not read: each state's own era is what is checked. */
    protocolVersion: 0,
    contractState: m.types.SerializedContractState.fromBytes('v9', account.state),
    zswapChainState: m.types.SerializedZswapChainState.fromBytes('v9', new m.ledger.ZswapChainState().serialize()),
    ledgerParameters: m.types.SerializedLedgerParameters.fromBytes('v9', parameters)
  };
  const publicDataProvider: PublicDataProvider = {
    queryZSwapAndContractState: (asked, at) =>
      Promise.resolve(
        asked.toLowerCase() === address && at?.type === 'blockHash' && at.blockHash === account.blockHash
          ? served
          : null
      ),
    queryBlock: notOffered,
    queryContractState: notOffered,
    queryDeployContractState: notOffered,
    queryUnshieldedBalances: notOffered,
    queryContractEvents: notOffered,
    queryLatestProtocolVersion: notOffered,
    watchForContractState: notOffered,
    watchForUnshieldedBalances: notOffered,
    watchForDeployTxData: notOffered,
    watchForTxData: notOffered,
    contractStateObservable: notOffered,
    unshieldedBalancesObservable: notOffered,
    contractEventsObservable: notOffered
  };
  return { blockHash: account.blockHash, moduleProvider: m.accountModuleFor(address), publicDataProvider };
};

/**
 * The calls and deploys a device builds, as Midnight.js builds them.
 *
 * @param m the Midnight.js, ledger and runtime modules this build loaded
 */
export const contractCallsOf = (m: CallMakers): ContractCalls => ({
  buildCall: async (
    zkConfig,
    { network, read, account, compiledContract, args = [], ...call },
    encryptionPublicKey
  ) => {
    const zswap = treeFor(m, read.zswap);
    const built = await m.contracts.createUnprovenCallTxFromInitialStates(
      zkConfig,
      {
        ...call,
        compiledContract: compiledOf(compiledContract),
        args: [...args],
        initialPrivateState: call.initialPrivateState,
        initialContractState: m.types.SerializedContractState.fromBytes('v9', read.contract),
        initialZswapChainState: m.types.SerializedZswapChainState.fromBytes('v9', zswap),
        ledgerParameters: m.types.SerializedLedgerParameters.fromBytes('v9', read.parameters),
        config: m.settingsFor(network)
      },
      encryptionPublicKey,
      account === undefined ? undefined : callingTheAccount(m, account, read.parameters)
    );
    const transaction = built.private.unprovenTx.deserialize({ v9: m.ledger.Transaction });
    return { private: { ...built.private, transaction } };
  },
  buildDeploy: async (
    zkConfig,
    coinPublicKey,
    { compiledContract, args, signingKey },
    encryptionPublicKey,
    network
  ) => {
    const built = await m.contracts.createUnprovenDeployTxFromVerifierKeys(
      zkConfig,
      coinPublicKey,
      {
        compiledContract: compiledOf(compiledContract),
        args: [...args],
        initialPrivateState: undefined,
        /* Where the deploy names no key, one is made and dropped, as the compact-js constructor does for itself. */
        signingKey: signingKey ?? m.ledger.sampleSigningKey()
      },
      encryptionPublicKey,
      m.settingsFor(network)
    );
    return {
      public: {
        contractAddress: built.public.contractAddress,
        initialContractState: built.public.initialContractState.deserialize({ v9: m.ContractState })
      },
      private: {
        unprovenTx: built.private.unprovenTx,
        transaction: built.private.unprovenTx.deserialize({ v9: m.ledger.Transaction }),
        newCoins: built.private.newCoins
      }
    };
  }
});
