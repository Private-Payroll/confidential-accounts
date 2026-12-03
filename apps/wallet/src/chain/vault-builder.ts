import { sha256 } from '@noble/hashes/sha2.js';

import ACCOUNT_MANIFEST from '../../../../contracts/managed/compiler/contract-manifest.json' with { type: 'json' };
import VAULT_MANIFEST from '../../../../contracts/managed-vault/compiler/contract-manifest.json' with { type: 'json' };
import { once } from '../../../../packages/web-shared/src/company-view-doors.js';
import type { WorkerDeps } from '../../../../packages/web-shared/src/vault-worker-entry.js';
import { checkedAccountKeys } from '../../../../packages/web-shared/src/vault-worker-entry.js';
import {
  byCircuitName,
  runtimeVersionOf,
  verifierOnlySource,
  zkConfigOver
} from '../../../../packages/web-shared/src/zk-config.js';
import { detailsOfKind } from '../../../../src/midnight/vault-details.js';
import { accountCallsWith } from './account-builder.js';
import {
  ACCOUNT_CIRCUITS_THE_WALLET_PROVES,
  VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
  VAULT_CIRCUITS_THE_WALLET_PROVES
} from './account-circuits.js';
import { contractPieces } from './contract-pieces.js';
import {
  makePinnedKeyMaterialProvider,
  type PinnedKeyMaterial,
  type PinnedKeyMaterialOptions
} from './key-material.js';
import { builderProving, type keptProvers, type ProofEvent } from './proving.js';

/*
 * The wallet's own vault builder: the page's builder given this wallet's pinned keys, checked against this build, and its
 * own prover; nothing here takes a key, a call or a proof from a page.
 */

export interface VaultBuilderOptions {
  /** Where the keys come from; the wallet's own origin and store unless a test says otherwise. */
  readonly keyMaterial?: Omit<
    PinnedKeyMaterialOptions,
    'accountCircuits' | 'compiledVerifierKeys' | 'vaultCircuits' | 'vaultVerifiers' | 'compiledVaultVerifierKeys'
  >;
  readonly provers?: ReturnType<typeof keptProvers>;
  readonly onProof?: (event: ProofEvent) => void;
}

/** The verifier keys of one contract, served only from the pinned files and checked against what this build compiled. */
const verifiersFrom = (
  fetch: (circuit: string) => Promise<Uint8Array>,
  expected: Readonly<Record<string, string>>,
  whose: string
) => checkedAccountKeys(fetch, expected, sha256, whose);

/** Loads the builder's dependencies once, on first use. */
export const vaultBuilderDeps = (options: VaultBuilderOptions = {}): (() => Promise<WorkerDeps>) =>
  once(async () => {
    const [pieces, vault] = await Promise.all([
      contractPieces(),
      import('../../../../contracts/managed-vault/contract/index.js')
    ]);
    const { compactJs, account } = pieces;
    const vaultVk = vault.expectedVk;
    const accountVk = account.expectedVk;
    const keyMaterial: PinnedKeyMaterial = makePinnedKeyMaterialProvider({
      ...options.keyMaterial,
      accountCircuits: ACCOUNT_CIRCUITS_THE_WALLET_PROVES,
      compiledVerifierKeys: accountVk,
      vaultCircuits: VAULT_CIRCUITS_THE_WALLET_PROVES,
      vaultVerifiers: VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
      compiledVaultVerifierKeys: vaultVk
    });
    const prove = builderProving(keyMaterial, {
      ...(options.provers === undefined ? {} : { provers: options.provers }),
      ...(options.onProof === undefined ? {} : { onProof: options.onProof })
    });
    const { CompiledContract } = compactJs;
    const compiledWith = (witnesses: unknown) =>
      CompiledContract.make('Vault', vault.Contract).pipe(CompiledContract.withWitnesses(witnesses));
    const deps: WorkerDeps = {
      ...accountCallsWith(pieces, keyMaterial),
      vault,
      compiled: compiledWith({
        noteToSpend: () => {
          throw new Error('a vault transaction built in this wallet spends no note.');
        },
        nonceSecret: () => {
          throw new Error('a vault transaction built in this wallet reads no nonce secret.');
        }
      }),
      compiledWith,
      zkConfig: zkConfigOver(
        verifierOnlySource((c) => keyMaterial.vaultVerifierKey(c), 'the vault'),
        byCircuitName,
        runtimeVersionOf(VAULT_MANIFEST, 'the vault')
      ),
      accountKeys: {
        ...verifiersFrom((c) => keyMaterial.accountVerifierKey(c), accountVk, 'the company account'),
        getArtifactRuntimeVersion: async () => runtimeVersionOf(ACCOUNT_MANIFEST, 'the company account')
      },
      accountExpectedVk: accountVk,
      provingWarmed: async () => {
        /* Every key this wallet proves with is vendored with it, so nothing is fetched ahead. */
      },
      vaultKeys: verifiersFrom((c) => keyMaterial.vaultVerifierKey(c), vaultVk, 'the vault'),
      vaultDetails: detailsOfKind(vault.pureCircuits),
      startPure: { vault: vault.pureCircuits, account: account.pureCircuits },
      prove
    };
    return deps;
  });
