import type { Hex } from '../../../src/core/crypto.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { refusedBeforeSending } from './hand-over.js';
import type { CreateVaultDoors } from './vault-doors.js';
import { theWalletsIndexer } from './vault-read-here.js';

/* Whether a vault's adoption again under a retire is already closed on the chain, read through the person's own
 * wallet's indexer: the account never forgets an adoption's approvals, so one under an older retire never gathers them. */

/** Why a vault is not adopted again under a retire whose adoption the chain already closed, and what clears it. */
export const ADOPTED_AGAIN_SINCE =
  'the vault was retired again since this retire, and its adoption under this one is already closed. ' +
  'Nothing was sent. Reload the page, and adopt it again under the newest retire.';

/** True when the chain shows the adoption round `adoption` of `vault` closed; throws when where it stands cannot be read. */
export async function adoptionAlreadyClosed(doors: CreateVaultDoors, vault: Hex, adoption: Hex): Promise<boolean> {
  const id = adoption.toLowerCase();
  let held: string | undefined;
  try {
    const indexer = await theWalletsIndexer(doors, vault);
    held = (
      await doors.builder.roundsOnChain({ account: String(doors.account).toLowerCase(), indexer, chainIds: [id] })
    )[id]?.held;
  } catch (e) {
    throw refusedBeforeSending(
      new Error(
        `where the vault's adoption stands could not be read from the chain (${messageOf(e).replace(/\.$/u, '')}). ` +
          'Nothing was sent. Press again in a minute.',
        { cause: e }
      )
    );
  }
  if (held === undefined)
    throw refusedBeforeSending(
      new Error(
        "the chain read did not say where the vault's adoption stands. Nothing was sent. Press again in a minute."
      )
    );
  return held === 'closed';
}
