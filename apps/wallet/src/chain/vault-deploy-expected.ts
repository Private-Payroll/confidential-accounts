import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import type { VaultDeployExpectations } from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { startingLedgerThrough } from 'vaults-web-shared/vault-as-deployed.js';

import { VAULT_CIRCUITS_THE_WALLET_DEPLOYS } from './account-circuits.js';
import { makePinnedKeyMaterialProvider, type PinnedKeyMaterial } from './key-material.js';

/** The verifier keys of this build's vault, from the wallet's own pinned files. */
type VaultVerifierKeys = Pick<PinnedKeyMaterial, 'vaultVerifierKey'>;

/**
 * What a new vault's deploy is held to before anybody is asked for its fee: this build's circuits, pinned to `account`,
 * held by `holders`, nothing written.
 * @throws when a key this wallet holds is not this build's, or cannot be read
 */
export async function vaultDeployExpected(
  { account, holders }: { readonly account: string; readonly holders: Committee },
  keys?: VaultVerifierKeys
): Promise<VaultDeployExpectations> {
  const [vault, runtime] = await Promise.all([
    import('vaults-contracts/vault'),
    import('@midnight-ntwrk/compact-runtime')
  ]);
  const held =
    keys ??
    makePinnedKeyMaterialProvider({
      vaultVerifiers: VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
      compiledVaultVerifierKeys: vault.expectedVk
    });
  const verifierKeys = new Map(
    await Promise.all(
      VAULT_CIRCUITS_THE_WALLET_DEPLOYS.map(async (c) => [c, await held.vaultVerifierKey(c)] as [string, Uint8Array])
    )
  );
  return {
    account,
    holders,
    verifierKeys,
    startingLedgerOf: startingLedgerThrough({ vault, runtimeState: runtime.ContractState })
  };
}
