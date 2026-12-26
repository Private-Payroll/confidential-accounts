/** Builds and proves, in the vault worker, the deploy that creates a vault held by its committee. */
import { toBase64 } from 'vaults-core/core/base64-bytes.js';

import { buildVaultBornHeld, type VaultBuilderDeps } from './vault-builder.js';
import type { VaultAnswer, VaultAsk } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-deps.js';

/** The asks that create a vault; any other ask is answered elsewhere, so this gives undefined. */
export const creationAnswered = async (
  _d: WorkerDeps,
  withNetwork: VaultBuilderDeps,
  ask: VaultAsk
): Promise<VaultAnswer | undefined> => {
  switch (ask.ask) {
    case 'born-held-vault': {
      const built = await buildVaultBornHeld(withNetwork, { account: ask.account, holders: ask.holders });
      return {
        id: ask.id,
        ok: true,
        ask: 'born-held-vault',
        vault: built.address,
        tx: toBase64(built.proven),
        landsBy: built.landsBy
      };
    }
    default:
      return undefined;
  }
};
