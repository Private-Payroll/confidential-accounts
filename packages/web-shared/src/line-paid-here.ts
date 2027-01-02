/** The one question asked of a run's line, private or public, before it is paid: does the account record it as paid? */
import type { Hex } from 'vaults-core/core/crypto.js';

import type { BuiltOnHereDoors } from './vault-doors.js';
import type { LineAtABlock } from './vault-payout-asks.js';
import { chainAtOneBlockHere } from './vault-read-here.js';
import type { PayoutChainOnTheWire, VaultBuilderClient } from './vault-worker-client.js';

/** What a line is asked about through: this device's vault worker, at the wallet's indexer. */
type LineDoors = BuiltOnHereDoors & { readonly builder: Pick<VaultBuilderClient, 'lineAtABlock'> };

/** The person was paid already, by another device or by the service this payment was given to. Nothing was sent now. */
export class PersonPaidAlready extends Error {
  constructor(
    readonly vault: Hex,
    readonly leaf: string
  ) {
    super("the company's account records this person as paid already, so nothing was sent.");
    this.name = 'PersonPaidAlready';
  }
}

/**
 * Whether the line `leaf` is paid, and what the vault holds, both at one block: the newest, or the block `chain` was
 * read at. Null when that could not be read, which means neither paid nor unpaid.
 */
export async function lineHere(
  doors: LineDoors,
  vault: Hex,
  leaf: string,
  chain?: PayoutChainOnTheWire
): Promise<LineAtABlock | null> {
  try {
    const { vaultState, accountState } = chain ?? (await chainAtOneBlockHere(doors, vault));
    return await doors.builder.lineAtABlock({ vaultState, accountState, leaf });
  } catch {
    /* unread: whoever asks goes on as if it had not, and the account itself still refuses to pay a line twice */
    return null;
  }
}

/** @throws PersonPaidAlready when the account records the line as paid at the block `chain` was read at. */
export async function refuseWhenPaid(
  doors: LineDoors,
  vault: Hex,
  leaf: string,
  chain: PayoutChainOnTheWire
): Promise<void> {
  if ((await lineHere(doors, vault, leaf, chain))?.paid === true) throw new PersonPaidAlready(vault, leaf);
}
