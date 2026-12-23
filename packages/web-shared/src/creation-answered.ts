/** Builds and proves, in the vault worker, the transactions that create a vault, hold it, and hand it over. */
import { toBase64 } from 'vaults-core/core/base64-bytes.js';

import {
  buildCommitteeHandover,
  buildVaultBornHeld,
  buildVaultDeploy,
  type VaultBuilderDeps
} from './vault-builder.js';
import type { VaultAnswer, VaultAsk } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-deps.js';

/** The asks that create a vault; any other ask is answered elsewhere, so this gives undefined. */
export const creationAnswered = async (
  _d: WorkerDeps,
  withNetwork: VaultBuilderDeps,
  ask: VaultAsk
): Promise<VaultAnswer | undefined> => {
  switch (ask.ask) {
    case 'deploy': {
      const built = await buildVaultDeploy(withNetwork, { account: ask.account });
      return {
        id: ask.id,
        ok: true,
        ask: 'deploy',
        vault: built.vault,
        temporaryKey: built.temporaryKey,
        tx: toBase64(built.proven)
      };
    }
    case 'born-held-vault': {
      const built = await buildVaultBornHeld(withNetwork, { account: ask.account, holders: ask.holders });
      return { id: ask.id, ok: true, ask: 'born-held-vault', vault: built.address, tx: toBase64(built.proven) };
    }
    case 'handover': {
      const built = await buildCommitteeHandover(withNetwork, {
        vault: ask.vault,
        counter: BigInt(ask.counter),
        temporaryKey: ask.temporaryKey,
        to: ask.to
      });
      return { id: ask.id, ok: true, ask: 'handover', tx: toBase64(built.proven) };
    }
    default:
      return undefined;
  }
};
