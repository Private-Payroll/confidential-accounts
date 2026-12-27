/** The providers Midnight.js builds, proves and reads an account's transactions through; none of them pays or sends. */
import type { ContractModuleProvider } from '@midnight-ntwrk/compact-runtime';
import type { ProvableCircuitId } from '@midnightntwrk/compact-js/effect/Contract';
import type { Ledger9ContractProviders } from '@midnightntwrk/midnight-js-contracts';
import type { MidnightConfig as TransactionSettings, MidnightProviders } from '@midnightntwrk/midnight-js-types';
import type { AccountPrivateState } from 'vaults-contracts/witnesses';

import { networkRecord } from '../core/networks.js';
import type { AccountContract } from './compiled-account.js';
import { INTENT_LIFETIME_MS } from './intent-lifetime.js';
import type { MidnightConfig } from './ledger.js';
import { entryPointsAtFrom, remoteProverOfNoSecret } from './remote-prover.js';

/**
 * What midnight-js stamps on every transaction it builds: the network, named by its record's key, and the intent
 * lifetime this application builds every transaction with. Refuses a network with no record.
 */
export const transactionSettingsFor = (network: string): TransactionSettings => ({
  networkId: networkRecord(network).id,
  ttlSeconds: INTENT_LIFETIME_MS / 1000
});

/**
 * The network id the providers were built for, from their transaction settings. Refuses providers that carry
 * none, because a transaction built without the right id is refused by the chain after its proof is paid for.
 */
export const networkIdOf = (providers: { config?: { networkId?: string } }): string => {
  const id = providers.config?.networkId;
  if (typeof id !== 'string' || id === '') {
    throw new Error(
      'these providers name no network, so no transaction can be built with them. ' +
        'Build them with contractProviders, which takes the network from its record.'
    );
  }
  return id;
};

/** What every provider set is built from, whoever pays for its transactions. */
export interface ContractProviderBundle {
  /** The network the transactions are built for, the proof server and the indexer. */
  config: MidnightConfig & { readonly proverUrl: string };
  /** Where the compiled contract's circuits and keys live. */
  artifactsPath: string;
  /** The SHA-256 of the release's manifest for those artefacts; when set, artefacts certified by any other manifest are refused. */
  expectedManifestHash?: string;
  /** Names the store the private state of this account is kept in. */
  privateStateId: string;
  /** Encrypts the private state store at rest. */
  storagePassword: () => Promise<string>;
  /**
   * Which compiled contract a cross-contract call reaches: a vault's provider set carries the one for its company
   * account (`accountModuleFor`), and an account's carries none, because no account circuit calls another contract.
   */
  contractModules?: ContractModuleProvider;

  /** Declares the prover at `config.proverUrl` this machine's own, so it may prove a call carrying its secrets. */
  proverIsThisMachine?: true;
}

/** The account contract's provider set, as Midnight.js types it for the account's circuits and private state. */
export type AccountProviders = Ledger9ContractProviders<AccountContract>;

/** A provider set without the two members that balance and submit, which depend on who pays. */
export type ContractProviders = Omit<AccountProviders, 'walletProvider' | 'midnightProvider'>;

/** The indexer's public data provider at `indexer`, through its options object; every provider set reads the chain here. */
export async function publicDataProviderAt(
  indexer: Pick<MidnightConfig, 'indexerUrl' | 'indexerWsUrl'>
): Promise<MidnightProviders['publicDataProvider']> {
  const { indexerPublicDataProvider } = await import('@midnightntwrk/midnight-js-indexer-public-data-provider');
  return indexerPublicDataProvider({ queryURL: indexer.indexerUrl, subscriptionURL: indexer.indexerWsUrl });
}

/**
 * Builds the members of a provider set that do not depend on who pays.
 * Imported when called, so loading this module needs no node, indexer or proof server.
 */
export async function contractProviders(b: ContractProviderBundle): Promise<ContractProviders> {
  const [{ NodeZkConfigProvider }, { httpClientProofProvider }, { levelPrivateStateProvider }, publicDataProvider] =
    await Promise.all([
      import('@midnightntwrk/midnight-js-node-zk-config-provider'),
      import('@midnightntwrk/midnight-js-http-client-proof-provider'),
      import('@midnightntwrk/midnight-js-level-private-state-provider'),
      publicDataProviderAt(b.config)
    ]);

  const zkConfigProvider = new NodeZkConfigProvider<ProvableCircuitId<AccountContract>>(b.artifactsPath, {
    expectedManifestHash: b.expectedManifestHash
  });

  const prover = httpClientProofProvider({ url: b.config.proverUrl, zkConfigProvider });
  return {
    config: transactionSettingsFor(b.config.networkId),
    zkConfigProvider,
    proofProvider:
      b.proverIsThisMachine === true ? prover : remoteProverOfNoSecret(prover, entryPointsAtFrom(publicDataProvider)),
    /* The signer's own private state stays on this machine; nothing in it is sent. */
    privateStateProvider: levelPrivateStateProvider<string, AccountPrivateState>({
      accountId: b.privateStateId,
      privateStateStoreName: b.privateStateId,
      privateStoragePasswordProvider: b.storagePassword
    }),
    publicDataProvider,
    ...(b.contractModules === undefined ? {} : { contractModuleProvider: b.contractModules })
  };
}
