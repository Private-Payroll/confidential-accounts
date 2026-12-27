/** What every money step on a vault reads the same way: its notes off the chain, the transaction that made one of its
 * outputs, the chain's time, and a coin or a time as it is written. */
import type { Hex } from 'vaults-core/core/crypto.js';

import type { NoteOnTheWire } from './vault-builder.js';
import { type ChainHereDoors, type VaultChainView } from './vault-doors.js';
import { notesOfARead, readHere, theWalletsIndexer } from './vault-read-here.js';
import type { CreatingTransactionAnswer, VaultBuilderClient } from './vault-worker-client.js';

/** A time written into a sentence a person reads: the moment a deposit or a payment still on its way can no longer land, in this browser's own language and zone. */
export const timeShown = (ms: number): string => new Date(ms).toLocaleString();

/** The vault's notes as the chain holds them, read on this device, for a step that only asks whether a note it sent or
 * spent has landed: as `vaultStandingHere` reads them, without asking the wallet who holds the vault. */
export async function notesAsThisDeviceReadsThem(
  doors: Pick<ChainHereDoors, 'builder' | 'indexer'>,
  vault: Hex
): Promise<VaultChainView> {
  return notesOfARead(vault, await readHere(doors, vault));
}

/** The vault's notes as the newest block holds them, and that block's own time, for a judgement that rests on time. */
export async function notesAtABlockHere(
  doors: Pick<ChainHereDoors, 'builder' | 'indexer'>,
  vault: Hex
): Promise<VaultChainView> {
  const indexer = await theWalletsIndexer(doors, vault);
  return notesOfARead(vault, await doors.builder.vaultOnChain({ vault, indexer, atABlock: true }));
}

/** The newest block's own time at the indexer the wallet names, epoch ms, or null when it could not be read. */
export async function chainTimeHere(
  doors: Pick<ChainHereDoors, 'account' | 'indexer'> & {
    readonly builder: Pick<VaultBuilderClient, 'accountPresence'>;
  },
  vault: Hex
): Promise<number | null> {
  const read = doors.builder.accountPresence;
  if (read === undefined) return null;
  const [answer] = await Promise.allSettled([
    theWalletsIndexer(doors, vault).then((indexer) =>
      read({ account: String(doors.account), indexer, transactions: [] })
    )
  ]);
  return answer.status === 'fulfilled' && Number.isFinite(answer.value.blockTime) ? answer.value.blockTime : null;
}

/** `not-yet` carries `listed` when the vault's history was read in full and no transaction on it makes the output; without
 * it, something could not be read. */
type CreatingTransactionFound =
  { state: 'found'; createdIn: Hex } | { state: 'not-yet'; listed?: 'none' } | { state: 'unknown'; why: string };

/** Which transaction created an output of this vault, as the chain says, or why it cannot be said: asked by the output's
 * commitment. A lookup only proposes one; the vault worker judges its events. */
export async function creatingTransactionOfOutput(
  doors: {
    readonly builder: Pick<VaultBuilderClient, 'creatingTransaction' | 'createdBy'>;
    readonly indexer: ChainHereDoors['indexer'];
  },
  vault: Hex,
  output: string,
  /** What the output is, as a refusal names it. */
  what = 'this deposit'
): Promise<CreatingTransactionFound> {
  const indexer = await theWalletsIndexer(doors, vault);
  let judged: CreatingTransactionAnswer;
  try {
    const found = await doors.builder.createdBy({ vault, commitment: output, indexer });
    if (found === null) return { state: 'not-yet', listed: 'none' };
    if (found.events.length === 0) return { state: 'not-yet' };
    const transactionHash = found.transactionHash.toLowerCase();
    judged = await doors.builder.creatingTransaction({
      vault,
      commitment: output,
      transactionHash,
      events: found.events
    });
  } catch {
    /* The history could not be read in full, or its answer judged: ask again. */
    return { state: 'not-yet' };
  }
  if (judged.state === 'found') return { state: 'found', createdIn: judged.createdIn as Hex };
  if (judged.state === 'refused')
    return { state: 'unknown', why: `the transfer this page was given does not show ${what}` };
  return { state: 'not-yet' };
}

export const lowerOf = (h: string): string => h.toLowerCase();
export const coinOnTheWire = (c: {
  readonly nonce: Hex;
  readonly token: Hex;
  readonly value: bigint;
}): NoteOnTheWire => ({ nonce: c.nonce, token: c.token, value: c.value.toString() });
