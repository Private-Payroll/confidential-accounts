import { remoteProverOfPayments } from 'vaults-core/midnight/remote-prover.js';
import { detailsOfKind } from 'vaults-core/midnight/vault-details.js';
import { once } from 'vaults-web-shared/company-view-doors.js';
import { provedTransaction } from 'vaults-web-shared/vault-proof-workers.js';
import type { WorkerDeps } from 'vaults-web-shared/vault-worker-entry.js';

import { accountCallsWith } from './account-builder.js';
import { contractKeys, contractKeySources } from './contract-keys.js';
import { contractPieces } from './contract-pieces.js';
import { walletKeyMaterial } from './key-material.js';
import { browserProvingProvider, builderProving, type keptProvers, type ProofEvent } from './proving.js';

/*
 * The wallet's own vault builder: the page's builder given this wallet's keys, checked against this build, and its
 * own prover, or the server a payment names; nothing here takes a key, a call or a proof from a page.
 */

interface VaultBuilderOptions {
  /** The address the wallet's proving keys are read from; the wallet's own when not given. */
  readonly keysAt?: string;
  readonly provers?: ReturnType<typeof keptProvers>;
  readonly onProof?: (event: ProofEvent) => void;
}

/** Loads the builder's dependencies once, on first use. */
export const vaultBuilderDeps = (options: VaultBuilderOptions = {}): (() => Promise<WorkerDeps>) =>
  once(async () => {
    const [pieces, vault, { compiledVault, compiledVaultWith }] = await Promise.all([
      contractPieces(),
      import('vaults-contracts/vault'),
      import('vaults-contracts/vault/compiled')
    ]);
    const { account } = pieces;
    const keys = contractKeySources(options.keysAt);
    const registry = contractKeys(keys);
    const keyMaterial = walletKeyMaterial(options.keysAt, registry);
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
        const server = proofServerAt(at, { keys: keysOfPayments(registry), check });
        return provedTransaction(remoteProverOfPayments(server, company), unproven);
      };
    const deps: WorkerDeps = {
      ...accountCallsWith(pieces, keys.account),
      vault,
      compiled: compiledVault,
      compiledWith: compiledVaultWith,
      zkConfig: keys.vault,
      accountExpectedVk: account.expectedVk,
      vaultDetails: detailsOfKind(vault.pureCircuits),
      startPure: { vault: vault.pureCircuits, account: account.pureCircuits },
      prove,
      proveAt
    };
    return deps;
  });
