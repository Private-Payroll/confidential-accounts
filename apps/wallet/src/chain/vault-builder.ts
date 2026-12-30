import { sha256 } from '@noble/hashes/sha2.js';
import VAULT_MANIFEST from 'vaults-contracts/vault/contract-manifest.json' with { type: 'json' };
import { remoteProverOfPayments } from 'vaults-core/midnight/remote-prover.js';
import { detailsOfKind } from 'vaults-core/midnight/vault-details.js';
import { once } from 'vaults-web-shared/company-view-doors.js';
import { provedTransaction } from 'vaults-web-shared/vault-proof-workers.js';
import type { WorkerDeps } from 'vaults-web-shared/vault-worker-entry.js';
import { checkedAccountKeys } from 'vaults-web-shared/vault-worker-entry.js';
import { byCircuitName, runtimeVersionOf, verifierOnlySource, zkConfigOver } from 'vaults-web-shared/zk-config.js';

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
import { browserProvingProvider, builderProving, type keptProvers, type ProofEvent } from './proving.js';

/*
 * The wallet's own vault builder: the page's builder given this wallet's pinned keys, checked against this build, and its
 * own prover, or the server a payment names; nothing here takes a key, a call or a proof from a page.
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
    const [pieces, vault, { compiledVault, compiledVaultWith }] = await Promise.all([
      contractPieces(),
      import('vaults-contracts/vault'),
      import('vaults-contracts/vault/compiled')
    ]);
    const { account } = pieces;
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
    const proving = {
      ...(options.provers === undefined ? {} : { provers: options.provers }),
      ...(options.onProof === undefined ? {} : { onProof: options.onProof })
    };
    const prove = builderProving(keyMaterial, proving);
    /* Midnight.js's client of a proof server is loaded only where a payment names one. */
    const proveAt: NonNullable<WorkerDeps['proveAt']> =
      ({ at }, company) =>
      async (unproven) => {
        const { keysOfPayments, proofServerAt } = await import('./proof-server.js');
        const { check } = browserProvingProvider(keyMaterial, proving);
        const server = proofServerAt(at, { keys: keysOfPayments(keyMaterial), check });
        return provedTransaction(remoteProverOfPayments(server, company), unproven);
      };
    const deps: WorkerDeps = {
      ...accountCallsWith(pieces, keyMaterial),
      vault,
      compiled: compiledVault,
      compiledWith: compiledVaultWith,
      zkConfig: zkConfigOver(
        verifierOnlySource((c) => keyMaterial.vaultVerifierKey(c), 'the vault'),
        byCircuitName,
        runtimeVersionOf(VAULT_MANIFEST, 'the vault')
      ),
      accountExpectedVk: accountVk,
      vaultKeys: verifiersFrom((c) => keyMaterial.vaultVerifierKey(c), vaultVk, 'the vault'),
      vaultDetails: detailsOfKind(vault.pureCircuits),
      startPure: { vault: vault.pureCircuits, account: account.pureCircuits },
      prove,
      proveAt
    };
    return deps;
  });
