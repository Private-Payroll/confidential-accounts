/** A contract's providers as a test stands them in: what the test hands answers, anything else is refused by name. */
import { fileURLToPath } from 'node:url';

import type { Contract, ProvableCircuitId } from '@midnightntwrk/compact-js/effect/Contract';
import type { Ledger9ContractProviders } from '@midnightntwrk/midnight-js-contracts';
import {
  type ContractPrivateStates,
  type MidnightProvider,
  type PrivateStateProvider,
  type ProofProvider,
  type PublicDataProvider,
  type VerifierKey,
  type WalletProvider,
  ZKConfigProvider
} from '@midnightntwrk/midnight-js-types';

import { type AccountContract, type CompiledAccount, compiledAccountContract } from '../midnight/compiled-account.js';
import type { AccountProviders } from '../midnight/providers.js';
import { TEST_SETTINGS } from './served-state.js';

/** What a test may hand for contract `C`: any members of each provider, the rest refusing when reached. */
export interface ProvidersHanded<C extends Contract.Any> {
  readonly publicDataProvider?: Partial<PublicDataProvider>;
  readonly privateStateProvider?: Partial<
    Omit<PrivateStateProvider<string, Contract.PrivateState<C>>, 'forContract'>
  > & {
    forContract?(address: string): Partial<ContractPrivateStates<string, Contract.PrivateState<C>>>;
  };
  readonly zkConfigProvider?:
    | ZKConfigProvider<ProvableCircuitId<C>>
    | { getVerifierKeys?(ids: ProvableCircuitId<C>[]): Promise<[ProvableCircuitId<C>, VerifierKey][]> };
  readonly config?: AccountProviders['config'];
  readonly proofProvider?: Partial<ProofProvider>;
  readonly walletProvider?: Partial<WalletProvider>;
  readonly midnightProvider?: Partial<MidnightProvider>;
}

const refused = (what: string): never => {
  throw new Error(`the test's providers were asked for ${what}, which this test does not hand them`);
};

/** What a test may hand for the account contract. */
export type AccountProvidersHanded = ProvidersHanded<AccountContract>;

class KeysAsHanded<K extends string> extends ZKConfigProvider<K> {
  constructor(private readonly handed: { getVerifierKeys?(ids: K[]): Promise<[K, VerifierKey][]> } = {}) {
    super();
  }

  getZKIR = async (): Promise<never> => refused("a circuit's ZKIR");
  getProverKey = async (): Promise<never> => refused('a prover key');
  getVerifierKey = async (): Promise<never> => refused('a verifier key');

  override async getVerifierKeys(ids: K[]): Promise<[K, VerifierKey][]> {
    return this.handed.getVerifierKeys === undefined ? refused('verifier keys') : this.handed.getVerifierKeys(ids);
  }
}

const privateStatesAt = <PS>(
  address: string,
  handed: Partial<ContractPrivateStates<string, PS>> = {}
): ContractPrivateStates<string, PS> => ({
  contractAddress: address,
  set: async () => refused('a private state write'),
  get: async () => refused('a private state read'),
  remove: async () => refused('a private state removal'),
  clear: async () => refused('a private state clear'),
  exportPrivateStates: async () => refused('a private state export'),
  importPrivateStates: async () => refused('a private state import'),
  ...handed
});

/** A full, typed provider set for the account contract over what `handed` gives. */
export const accountProvidersAnswering = (handed: AccountProvidersHanded = {}): AccountProviders =>
  providersAnswering<AccountContract>(handed);

/** A full, typed provider set for contract `C` over what `handed` gives. */
export function providersAnswering<C extends Contract.Any>(
  handed: ProvidersHanded<C> = {}
): Ledger9ContractProviders<C> {
  const { forContract, ...privateState } = handed.privateStateProvider ?? {};
  return {
    config: handed.config ?? TEST_SETTINGS,
    zkConfigProvider:
      handed.zkConfigProvider instanceof ZKConfigProvider
        ? handed.zkConfigProvider
        : new KeysAsHanded<ProvableCircuitId<C>>(handed.zkConfigProvider),
    publicDataProvider: {
      queryBlock: async () => refused('a block'),
      queryContractState: async () => refused('a contract state'),
      queryZSwapAndContractState: async () => refused('a zswap state'),
      queryDeployContractState: async () => refused('a deploy state'),
      queryUnshieldedBalances: async () => refused('unshielded balances'),
      watchForContractState: async () => refused('a contract state watch'),
      watchForUnshieldedBalances: async () => refused('an unshielded balance watch'),
      watchForDeployTxData: async () => refused('a deploy watch'),
      watchForTxData: async () => refused('a transaction watch'),
      contractStateObservable: () => refused('a contract state stream'),
      unshieldedBalancesObservable: () => refused('an unshielded balance stream'),
      queryContractEvents: async () => refused('contract events'),
      contractEventsObservable: () => refused('a contract event stream'),
      queryLatestProtocolVersion: async () => refused('the protocol version'),
      ...handed.publicDataProvider
    },
    privateStateProvider: {
      forContract: (address) => privateStatesAt(address, forContract?.(address)),
      clearAll: async () => refused('a private state clear'),
      setSigningKey: async () => refused('a signing key write'),
      getSigningKey: async () => refused('a signing key read'),
      removeSigningKey: async () => refused('a signing key removal'),
      clearSigningKeys: async () => refused('a signing key clear'),
      exportSigningKeys: async () => refused('a signing key export'),
      importSigningKeys: async () => refused('a signing key import'),
      ...privateState
    },
    proofProvider: { supportedEras: ['v9'], proveTx: async () => refused('a proof'), ...handed.proofProvider },
    walletProvider: {
      supportedEras: ['v9'],
      balanceTx: async () => refused('a balance'),
      getCoinPublicKey: () => refused('a coin public key'),
      getEncryptionPublicKey: () => refused('an encryption public key'),
      ...handed.walletProvider
    },
    midnightProvider: {
      supportedEras: ['v9'],
      submitTx: async () => refused('a submission'),
      ...handed.midnightProvider
    }
  };
}

/** The real compiled account contract, for a test that hands a ledger or a write capability one. */
export const theCompiledAccount = (): Promise<CompiledAccount> =>
  compiledAccountContract(fileURLToPath(new URL('../../contracts/managed', import.meta.url)));
