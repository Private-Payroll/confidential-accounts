import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import type { VaultDeployExpectations } from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { startingLedgerThrough } from 'vaults-web-shared/vault-as-deployed.js';

import { VAULT_CIRCUITS_THE_WALLET_DEPLOYS } from './account-circuits.js';

/**
 * What a new vault's deploy is held to before anybody is asked for its fee: this build's circuits, pinned to `account`,
 * held by `holders`, nothing written.
 * @param keysAt the address the wallet's keys are read from; its own when not given
 * @throws when a key this wallet holds is not this build's, or cannot be read
 */
export async function vaultDeployExpected(
  { account, holders }: { readonly account: string; readonly holders: Committee },
  keysAt?: string
): Promise<VaultDeployExpectations> {
  const [vault, runtime, { contractKeySources }] = await Promise.all([
    import('vaults-contracts/vault'),
    import('@midnight-ntwrk/compact-runtime'),
    import('./contract-keys.js')
  ]);
  const verifierKeys = new Map<string, Uint8Array>(
    await contractKeySources(keysAt).vault.getVerifierKeys([...VAULT_CIRCUITS_THE_WALLET_DEPLOYS])
  );
  return {
    account,
    holders,
    verifierKeys,
    startingLedgerOf: startingLedgerThrough({ vault, runtimeState: runtime.ContractState })
  };
}
