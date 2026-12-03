/**
 * What the vault worker builds with, loaded once on the first ask that needs it; every proving file it reads is
 * checked against this build before it is used.
 */
import { sha256 } from '@noble/hashes/sha2.js';

import type * as AccountModule from '../../../contracts/managed/contract/index.js';
import type * as VaultModule from '../../../contracts/managed-vault/contract/index.js';
import type { ContractHistory } from '../../../src/midnight/contract-history.js';
import type { indexerTransactionsByIdentifier } from '../../../src/midnight/note-index.js';
import { detailsOfKind } from '../../../src/midnight/vault-details.js';
import { keyLocationOf, ZKIR_ENGINES } from '../../../src/midnight/wasm-proving.js';
import { once } from './company-view-doors.js';
import { contractCallsOf } from './contract-call-built.js';
import type { GovernedCallDeps } from './governed-call-builder.js';
import { type IDBFactoryLike, IndexedDbArtefactCache } from './key-material.js';
import { toldOfEachCall, toldThePage } from './proving-told-to-the-page.js';
import { checkedAccountKeys, provingWarmed, thisBuildsSources } from './this-builds-proving-material.js';
import type { VaultBuilderDeps } from './vault-builder.js';
import type { VaultChainSource } from './vault-on-chain-here.js';
import { proofProviderOnWorkers, provedTransaction } from './vault-proof-workers.js';
import { byCircuitName, runtimeVersionOf, zkConfigOver } from './zk-config.js';

/** A contract's verifying keys, each checked against this build's own digest for it before it is used. */
export interface CheckedVerifierKeys {
  getVerifierKey(c: string): Promise<Uint8Array>;
  getVerifierKeys(cs: readonly string[]): Promise<[string, Uint8Array][]>;
}

/** What the loader reads from the thread it runs on: its store, its fetch, its console, and the page, if any, it tells. */
export interface LoaderScope {
  readonly indexedDB: IDBFactoryLike;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  readonly console?: { warn?(why: string): void };
  postMessage?(m: unknown): void;
  readonly Worker?: unknown;
  readonly navigator?: { readonly hardwareConcurrency?: unknown };
}

/** What this worker builds with: the vault's builder, with the account's circuits and compiled ledger reader beside it. */
export type WorkerDeps = Omit<VaultBuilderDeps, 'network' | 'ledger' | 'runtimeState'> & {
  vault: typeof VaultModule;
  accountLedger: typeof AccountModule.ledger;
  accountPure: typeof AccountModule.pureCircuits;
} & Omit<GovernedCallDeps, 'random' | 'network'> & {
    /**
     * Every account verifying key from this app's origin, each checked against the compiled module's digest;
     * Midnight.js reads the runtime version to tell which ledger a new account's deploy is for.
     */
    accountKeys: CheckedVerifierKeys & { getArtifactRuntimeVersion(): Promise<string> };
    /**
     * The compiled account's digest of each circuit's verifying key, which a vault's account is held against;
     * absent, every read that holds an account against it refuses.
     */
    accountExpectedVk?: Readonly<Record<string, string>>;
    /** Every vault circuit's verifying key, checked the same way against the compiled vault's own digests. */
    vaultKeys: CheckedVerifierKeys;
    /** Fetches and checks the public parameters every circuit this app proves needs, and a deposit's keys, ahead of any proof. */
    provingWarmed: () => Promise<void>;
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

/**
 * The size of public parameters a circuit file needs, read with the prover package its name says it is for: a
 * contract's circuit with the contract prover, one of the network's own with the network's.
 */
const sizeOfCircuit = async (circuit: Uint8Array, location: string): Promise<number> => {
  const kind = keyLocationOf(location)?.kind;
  if (kind === undefined) throw new Error(`"${location}" names no circuit this app proves, so its size was not read.`);
  return (await ZKIR_ENGINES[kind]()).Zkir.deserialize(circuit).getK();
};

/** The modules the worker builds with: WebAssembly or large, so imported only when first needed. */
const modulesBuiltWith = () =>
  Promise.all([
    import('@midnightntwrk/ledger-v9'),
    import('@midnight-ntwrk/compact-runtime'),
    import('@midnight-ntwrk/midnight-js-contracts'),
    import('@midnight-ntwrk/compact-js'),
    import('../../../contracts/managed-vault/contract/index.js'),
    import('../../../src/midnight/wasm-proving.js'),
    import('../../../contracts/managed/contract/index.js'),
    import('../../../contracts/src/witnesses.js'),
    import('../../../contracts/managed-vault/compiler/contract-manifest.json'),
    import('../../../contracts/managed/compiler/contract-manifest.json'),
    import('../../../apps/wallet/public/keys/manifest.json'),
    import('@midnight-ntwrk/midnight-js-types'),
    import('../../../src/midnight/providers.js'),
    import('../../../src/midnight/contract-modules.js')
  ]);

/** Everything heavy, loaded the first time it is needed and kept. */
export const loadDeps = (scope: LoaderScope): (() => Promise<WorkerDeps>) =>
  once(async (): Promise<WorkerDeps> => {
    const [
      ledger,
      runtime,
      contracts,
      compactJs,
      vault,
      proving,
      account,
      accountWitnesses,
      vaultManifest,
      accountManifest,
      networkKeys,
      types,
      providers,
      modules
    ] = await modulesBuiltWith();
    const options = {
      /* A store that will not keep a file costs a download; it is said in this thread's console. */
      cache: new IndexedDbArtefactCache(scope.indexedDB, undefined, (why: string) => scope.console?.warn?.(why)),
      fetchImpl: scope.fetch.bind(scope)
    };
    const vaultCompiled = vaultManifest.default;
    const accountCompiled = accountManifest.default;
    const built = thisBuildsSources(options, {
      vault: { expectedVk: vault.expectedVk, manifest: vaultCompiled },
      account: { expectedVk: account.expectedVk, manifest: accountCompiled },
      network: networkKeys.default
    });
    /* Every fetch of proving material is told to the page, where there is one, so a long download is not taken for a worker gone quiet. */
    const page = { postMessage: (m: unknown) => scope.postMessage?.(m) };
    const busy = () => toldThePage(page, { kind: 'vault-worker-busy' });
    const source = toldOfEachCall(built.source, busy);
    const vaultFolder = toldOfEachCall(built.vault, busy);
    const accountFolder = toldOfEachCall(built.account, busy);
    /* Each proof on a thread of its own where this thread can start one (`vault-proof-workers.ts`); on this thread where it cannot. */
    const prover = await proofProviderOnWorkers(source, scope, () => proving.wasmProofProvider(source));
    const { CompiledContract } = compactJs;
    const zkConfig = zkConfigOver(source, byCircuitName, runtimeVersionOf(vaultCompiled, 'the vault'));
    const accountRuntime = runtimeVersionOf(accountCompiled, 'the company account');
    const compiled = CompiledContract.make('Vault', vault.Contract).pipe(
      CompiledContract.withWitnesses({
        /* No transaction built here spends a note, so nothing may ask for one. */
        noteToSpend: () => {
          throw new Error('a vault transaction built on this device spends no note.');
        },
        nonceSecret: () => {
          throw new Error('a vault transaction built on this device reads no nonce secret.');
        }
      })
    );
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
      compiled,
      /* A payment out is the one transaction built here that spends a note, and it hands in the one it chose. */
      compiledWith: (witnesses: unknown) =>
        CompiledContract.make('Vault', vault.Contract).pipe(CompiledContract.withWitnesses(witnesses)),
      zkConfig,
      /* The company account with its own witnesses: each call is handed its record as a value, never a store. */
      accountCompiled: CompiledContract.make('ConfidentialAccount', account.Contract).pipe(
        CompiledContract.withWitnesses(accountWitnesses.witnesses)
      ),
      accountZkConfig: zkConfigOver(source, byCircuitName, accountRuntime),
      accountPure: account.pureCircuits,
      accountKeys: {
        ...checkedAccountKeys((c) => accountFolder.artefact('verifier', c), account.expectedVk, sha256),
        getArtifactRuntimeVersion: async () => accountRuntime
      },
      accountExpectedVk: account.expectedVk,
      provingWarmed: () => provingWarmed(source, sizeOfCircuit),
      vaultKeys: checkedAccountKeys((c) => vaultFolder.artefact('verifier', c), vault.expectedVk, sha256, 'the vault'),
      accountLedger: account.ledger,
      /* The vault's two details circuits, paired once: what a payee's leaf is made with when a run is rebuilt here. */
      vaultDetails: detailsOfKind(vault.pureCircuits),
      startPure: { vault: vault.pureCircuits, account: account.pureCircuits },
      prove: async (unproven: unknown) => provedTransaction(prover, unproven)
    };
  });
