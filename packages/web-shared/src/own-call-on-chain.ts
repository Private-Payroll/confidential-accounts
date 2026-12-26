/** What the chain says of a call this device sent, looked for by the transaction's own identifiers, which no fee changes. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { VaultCallOnChain } from 'vaults-core/midnight/note-index.js';

import type { ChainHereDoors } from './vault-doors.js';
import { theWalletsIndexer } from './vault-read-here.js';
import type { VaultBuilderClient } from './vault-worker-client.js';
import { VaultAskFailed } from './vault-worker-client.js';

/** The chain's answer, or `cannot` when it could not be asked, which says nothing about whether the call landed. */
export type OwnCallSeen = VaultCallOnChain | { readonly of: 'cannot'; readonly why: string };

/**
 * Names a failure after a step was sent without a failed worker ask's own try-again sentence, which a notice that must
 * stop a second payment may never say.
 */
export const whyAfterTheSend = (e: unknown): string =>
  e instanceof VaultAskFailed
    ? `this page's check of it did not finish (${e.reason}${e.reason === 'answered' && e.workerName !== undefined ? `, ${e.workerName}` : ''})`
    : messageOf(e);

/** Whether the one call to `vault` in a transaction this device kept took effect, asked at the wallet's indexer. */
export async function ownCallOnChain(
  doors: {
    readonly builder: Pick<VaultBuilderClient, 'vaultCallOnChain'>;
    readonly indexer: ChainHereDoors['indexer'];
  },
  vault: Hex,
  { transaction, entryPoints }: { readonly transaction: string; readonly entryPoints: readonly string[] }
): Promise<OwnCallSeen> {
  if (typeof doors.builder.vaultCallOnChain !== 'function') {
    return { of: 'cannot', why: 'this page cannot ask the chain about a call by its own transaction' };
  }
  try {
    return await doors.builder.vaultCallOnChain({
      vault,
      entryPoints: [...entryPoints],
      transaction,
      indexer: await theWalletsIndexer(doors, vault)
    });
  } catch (e) {
    return { of: 'cannot', why: whyAfterTheSend(e) };
  }
}
