/** Every coin the chain has ever created for one vault, read from the indexer's history. */
import type { Hex } from '../core/crypto.js';
import { bare } from './account-deploy.js';
import type { NoteEvents, ServedEvent, VaultTransactions } from './note-index.js';

/** The ledger's commitment of every coin the chain has ever created for one vault, spent or not; whole, or it throws. */
export interface VaultOutputHistory {
  everCreated(vault: Hex): Promise<ReadonlySet<string>>;
}

/**
 * Adds to `made` the commitment of every output among `served` that the chain created for `vault`. An output of the
 * vault's served without its commitment stops the read, because the list would have a hole in it.
 */
export function outputsMadeFor(vault: Hex, served: Iterable<ServedEvent>, made: Set<string>): Set<string> {
  const mine = bare(vault);
  for (const e of served) {
    if (e.details.tag !== 'zswapOutput') continue;
    if (typeof e.details.contract !== 'string' || bare(e.details.contract) !== mine) continue;
    if (typeof e.details.commitment !== 'string') {
      throw new Error(
        'an output the chain created for this vault was served without its commitment, so the ' +
          'list of coins this vault has ever held has a hole in it. Read again.'
      );
    }
    made.add(bare(e.details.commitment));
  }
  return made;
}

/**
 * The history read from the chain: every output the vault owns from every transaction that acted on it. A transaction
 * that cannot be read stops the read rather than being skipped, so the answer is never short.
 */
export const vaultOutputHistoryFrom = (chain: {
  readonly transactions: VaultTransactions;
  readonly events: NoteEvents;
}): VaultOutputHistory => ({
  async everCreated(vault) {
    const hashes = await chain.transactions.of(vault);
    const made = new Set<string>();
    for (const hash of hashes) {
      outputsMadeFor(vault, await chain.events.eventsOf({ hash }), made);
    }
    return made;
  }
});
