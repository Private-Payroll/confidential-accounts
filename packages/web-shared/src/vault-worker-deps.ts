/**
 * What the company page's own vault worker works with, loaded once on the first ask that needs it. It reads and checks
 * by its build's own digests, holding no key: every call is built and proved in the person's wallet, with the wallet's.
 */
import type * as AccountModule from 'vaults-contracts/account';
import type * as VaultModule from 'vaults-contracts/vault';
import { NothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import type { ContractHistory } from 'vaults-core/midnight/contract-history.js';
import type { indexerTransactionsByIdentifier } from 'vaults-core/midnight/note-index.js';
import { detailsOfKind } from 'vaults-core/midnight/vault-details.js';

import { once } from './company-view-doors.js';
import type { GovernedCallDeps } from './governed-call-builder.js';
import type { VaultBuilderDeps } from './vault-builder.js';
import type { VaultChainSource } from './vault-on-chain-here.js';
import { runtimeVersionOf } from './zk-config.js';

/** What this worker builds with: the vault's builder, with the account's circuits and compiled ledger reader beside it. */
export type WorkerDeps = Omit<VaultBuilderDeps, 'network' | 'ledger'> & {
  vault: typeof VaultModule;
  accountLedger: typeof AccountModule.ledger;
  accountPure: typeof AccountModule.pureCircuits;
} & Omit<GovernedCallDeps, 'random' | 'network'> & {
    /**
     * The compiled account's digest of each circuit's verifying key, which a vault's account is held against;
     * absent, every read that holds an account against it refuses.
     */
    accountExpectedVk?: Readonly<Record<string, string>>;
    /** Where a vault is read from, at the indexer the wallet names; absent, the indexer itself. A test hands its own. */
    chainSourceAt?: (indexer: { indexerUri: string; indexerWsUri: string }) => VaultChainSource;
    /** Where an account's history is read from, at the indexer the wallet names; absent, the indexer itself. A test hands its own. */
    historyAt?: (indexer: { indexerUri: string; indexerWsUri: string }) => ContractHistory;
    /** Where transactions are looked up by identifier: the indexer the wallet names, unless a test stands one in. */
    transactionsAt?: (indexer: {
      indexerUri: string;
      indexerWsUri: string;
    }) => ReturnType<typeof indexerTransactionsByIdentifier>;
  };

/** The modules the worker builds with: WebAssembly or large, so imported only when first needed. */
const modulesBuiltWith = () =>
  Promise.all([
    import('@midnightntwrk/ledger-v9'),
    import('@midnight-ntwrk/compact-runtime'),
    import('@midnightntwrk/midnight-js-contracts'),
    import('vaults-contracts/vault'),
    import('vaults-contracts/account'),
    import('vaults-contracts/account/compiled'),
    import('vaults-contracts/vault/compiled'),
    import('vaults-contracts/vault/contract-manifest.json'),
    import('vaults-contracts/account/contract-manifest.json'),
    import('@midnightntwrk/midnight-js-types'),
    import('vaults-core/midnight/providers.js'),
    import('vaults-core/midnight/contract-modules.js'),
    import('./verifier-keys-in-hand.js')
  ]);

/** Everything heavy, loaded the first time it is needed and kept. */
export const loadDeps = (): (() => Promise<WorkerDeps>) =>
  once(async (): Promise<WorkerDeps> => {
    const [
      ledger,
      runtime,
      contracts,
      vault,
      account,
      { compiledAccount },
      { compiledVault, compiledVaultWith },
      vaultManifest,
      accountManifest,
      types,
      providers,
      modules,
      { VerifierKeysInHand }
    ] = await modulesBuiltWith();
    /* A builder needs a source of keys to name its contract runtime. This one holds none, so no call is finished here. */
    const noKeys = (manifest: unknown, whose: string) =>
      new VerifierKeysInHand(new Map(), runtimeVersionOf(manifest, whose));
    return {
      ledger,
      vault,
      runtimeState: runtime.ContractState,
      /* The signer-tree pieces a batch's holders are read off, and checked against the root they name, with. */
      accountTree: {
        StateBoundedMerkleTree: runtime.StateBoundedMerkleTree,
        CompactTypeBytes: runtime.CompactTypeBytes,
        CompactTypeMerkleTreeDigest: runtime.CompactTypeMerkleTreeDigest
      },
      contracts: contractCallsOf({
        contracts,
        types,
        ledger,
        ContractState: runtime.ContractState,
        settingsFor: providers.transactionSettingsFor,
        accountModuleFor: modules.accountModuleFor
      }),
      compiled: compiledVault,
      /* A payment out is the one transaction that spends a note, and it hands in the one it chose. */
      compiledWith: compiledVaultWith,
      zkConfig: noKeys(vaultManifest.default, 'the vault'),
      /* The company account with its own witnesses: each call is handed its record as a value, never a store. */
      accountCompiled: compiledAccount,
      accountZkConfig: noKeys(accountManifest.default, 'the company account'),
      accountPure: account.pureCircuits,
      accountExpectedVk: account.expectedVk,
      accountLedger: account.ledger,
      /* The vault's two details circuits, paired once: what a payee's leaf is made with when a run is rebuilt here. */
      vaultDetails: detailsOfKind(vault.pureCircuits),
      startPure: { vault: vault.pureCircuits, account: account.pureCircuits },
      prove: () =>
        Promise.reject(
          new NothingWasSent(
            "This page proves nothing, so nothing was sent. The person's own wallet makes every proof."
          )
        )
    };
  });
