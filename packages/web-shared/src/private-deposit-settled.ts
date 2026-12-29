/** Settles a private deposit kept on this device by what the chain shows, and records it once the vault holds it. */
import { type Hex } from 'vaults-core/core/crypto.js';
import { canNoLongerLand } from 'vaults-core/midnight/intent-lifetime.js';
import { afterDeposit } from 'vaults-core/midnight/vault-note-deposit.js';
import { isALostPoolRace, VaultPoolUnreadable } from 'vaults-core/midnight/vault-pool.js';

import { letGo, overOnItsLine } from './deposit-line-ended.js';
import type { Kept } from './in-flight-on-this-device.js';
import { ownCallOnChain } from './own-call-on-chain.js';
import {
  type DepositInFlight,
  DepositLandedNotYetRecorded,
  depositLandsBy,
  type DepositsInFlight,
  DepositStillInFlight
} from './private-deposit-in-flight.js';
import { depositAsTheChainShows } from './private-deposit-judged.js';
import { type ChainHereDoors, type PoolDoors, until as untilSeen, type VaultChainView } from './vault-doors.js';
import { poolOf, vaultRecordOpened } from './vault-record-opened.js';
import { creatingTransactionOfOutput, notesAtABlockHere } from './vault-step-reads.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** What settling a deposit kept on its way reads and files. */
export interface DepositSettlingDoors extends PoolDoors {
  readonly builder: VaultBuilderClient;
  readonly indexer: ChainHereDoors['indexer'];
  /** Where this device keeps a deposit it may have sent until the chain holds it or it can no longer land. */
  readonly inFlight: DepositsInFlight;
}

/** The one circuit of the vault a private deposit calls. */
export const A_PRIVATE_DEPOSIT = 'deposit';

/** Whether a read of the vault can say a deposit never landed: its notes, every coin ever made for it and a block's time. */
const saysWhatNeverLanded = (
  view: VaultChainView
): view is VaultChainView & Required<Pick<VaultChainView, 'notes' | 'everCreated' | 'blockTime'>> =>
  view.onChain === true && Array.isArray(view.notes) && Array.isArray(view.everCreated) && view.blockTime !== undefined;

const inFlightCoin = (d: DepositInFlight) => ({
  nonce: d.coin.nonce,
  token: d.coin.token,
  value: BigInt(d.coin.value)
});

/** What a deposit left in the vault's record, once the chain holds it. */
export interface DepositRecorded {
  readonly note: { nonce: Hex; token: Hex; value: bigint; createdIn?: Hex };
  /** Present, saying why, when the note is recorded without its creating transaction, so it cannot be paid out yet. */
  readonly notYetSpendable?: string;
}

/**
 * Records once a deposit the vault's notes hold, and forgets it as in flight; `giveUp`, past its time to live, records
 * it without the transaction that made it if that still cannot be read.
 */
export async function recordLandedDeposit(
  doors: DepositSettlingDoors,
  vault: Hex,
  d: Kept<DepositInFlight>,
  output: string,
  how: { readonly waiting: boolean; readonly giveUp: boolean }
): Promise<DepositRecorded> {
  const coin = inFlightCoin(d);
  let found = await creatingTransactionOfOutput(doors, vault, output);
  if (found.state === 'not-yet' && how.waiting) {
    found =
      (await untilSeen(doors, async () => {
        const again = await creatingTransactionOfOutput(doors, vault, output);
        return again.state === 'not-yet' ? null : again;
      })) ?? found;
  }
  if (found.state === 'not-yet') {
    /* The vault holds the note and its transaction is not readable yet: nothing is written, and asking again answers it. */
    if (!how.giveUp) throw new DepositLandedNotYetRecorded(vault);
    found = { state: 'unknown', why: 'this page could not read the transfer that brought it in' };
  }
  const note = { ...coin, ...(found.state === 'found' ? { createdIn: found.createdIn } : {}) };
  const pool = poolOf(doors);
  const ATTEMPTS = 5;
  for (let attempt = 1; ; attempt += 1) {
    const now = await pool.load(vault);
    if (now.notes.some((n) => n.nonce.toLowerCase() === coin.nonce.toLowerCase())) break;
    try {
      await pool.save(vault, { notes: afterDeposit(now, note).notes }, now.readAt);
      break;
    } catch (cause) {
      if (!isALostPoolRace(cause) || attempt === ATTEMPTS) throw cause;
    }
  }
  /* Kept before the record on its way is let go, so a rebuild here finds the coin even where the service withholds the
   * journal and the pool. A keep that fails loses only this device's extra copy: the vault's record holds the coin. */
  await Promise.allSettled([doors.kept?.keep(vault, [coin])]);
  await letGo(doors, vault, d.claim);
  return { note, ...(found.state === 'unknown' ? { notYetSpendable: found.why } : {}) };
}

/**
 * How a deposit kept on its way ended, judged on the vault read AT the block whose time was read; nothing is written.
 * @throws DepositStillInFlight while it may still land, or while the chain cannot be read
 */
async function endedAsTheChainShows(
  doors: DepositSettlingDoors,
  vault: Hex,
  d: DepositInFlight,
  view?: VaultChainView
): Promise<Awaited<ReturnType<typeof depositAsTheChainShows>> & { readonly past: boolean }> {
  const until = depositLandsBy(d);
  const seen =
    view ??
    (await notesAtABlockHere(doors, vault).catch(() => {
      /* A chain that answers nothing settles nothing: the record stays. */
      return null;
    }));
  if (seen === null || !saysWhatNeverLanded(seen)) throw new DepositStillInFlight(vault, until, true);
  const shown = await depositAsTheChainShows(doors, vault, d.coin, seen, vaultRecordOpened(doors));
  const past = d.timeToLive === undefined ? seen.blockTime > until : canNoLongerLand(d.timeToLive, seen.blockTime);
  if (shown.is === 'unseen' && !past && !(await refusedByTheChain(doors, vault, d)))
    throw new DepositStillInFlight(vault, until);
  return { ...shown, past };
}

/** The deposit kept on its way into a vault, as a person is told of it before another goes in. */
export type EarlierDeposit =
  | {
      readonly now: 'may-arrive';
      readonly until: number;
      /** The chain could not be read, so nothing says yet how it ended. */
      readonly unread: boolean;
    }
  | {
      /** `owed-its-record`: it arrived, and the vault's record does not hold it. `record-closed`: it arrived, and that
       * record does not open for this seat yet, so whether it holds it is not known. */
      readonly now: 'arrived' | 'owed-its-record' | 'record-closed' | 'never-arrived';
      readonly token: Hex;
      readonly value: string;
      /** The claim of the very record looked at, so the one told of is the one marked. */
      readonly claim: string;
    };

/** What became of the deposit kept on its way, read and nothing written; null when none is kept that nobody was told of. */
export async function earlierDepositHere(doors: DepositSettlingDoors, vault: Hex): Promise<EarlierDeposit | null> {
  const d = await doors.inFlight.get(vault);
  if (d === null || d.told === true) return null;
  const { token, value } = d.coin;
  try {
    const { is } = await endedAsTheChainShows(doors, vault, d);
    const owed = is === 'held' || is === 'made-unnamed';
    return {
      now: is === 'unseen' ? 'never-arrived' : owed ? 'owed-its-record' : 'arrived',
      token,
      value,
      claim: d.claim
    };
  } catch (e) {
    if (e instanceof DepositStillInFlight) return { now: 'may-arrive', until: e.until, unread: e.unread };
    /* The judge opens the vault's record only for a coin the chain shows was made in this vault. */
    if (e instanceof VaultPoolUnreadable) return { now: 'record-closed', token, value, claim: d.claim };
    throw e;
  }
}

/** Marks the deposit the person was shown the end of, and no other kept since. It stays kept until it is settled. */
export async function earlierDepositTold(
  doors: Pick<DepositSettlingDoors, 'inFlight'>,
  vault: Hex,
  shown: string
): Promise<void> {
  const d = await doors.inFlight.get(vault);
  if (d === null || d.claim !== shown) return;
  const { claim, ...record } = d;
  await doors.inFlight.update(vault, claim, { ...record, told: true });
}

/**
 * Settles a deposit kept on its way by how it ended: recorded, forgotten or kept.
 * @throws DepositStillInFlight while it may still land, or while the chain cannot be read
 */
export async function settleDepositInFlight(
  doors: DepositSettlingDoors,
  vault: Hex,
  view?: VaultChainView
): Promise<
  | { state: 'none' | 'never-landed' | 'already-recorded' | 'landed-and-since-spent' }
  | ({ state: 'recorded' } & DepositRecorded)
> {
  const d = await doors.inFlight.get(vault);
  if (d === null) return { state: 'none' };
  const { is, output, past } = await endedAsTheChainShows(doors, vault, d, view);
  if (is === 'recorded' || is === 'spent') {
    await letGo(doors, vault, d.claim);
    return { state: is === 'recorded' ? 'already-recorded' : 'landed-and-since-spent' };
  }
  if (is === 'held') {
    return {
      state: 'recorded',
      ...(await recordLandedDeposit(doors, vault, d, output, { waiting: false, giveUp: past }))
    };
  }
  if (is === 'made-unnamed') throw new DepositLandedNotYetRecorded(vault);
  /* A record that names its own end is over before its journal line's window is, so its line is ended with it. */
  if (d.timeToLive === undefined) await letGo(doors, vault, d.claim);
  else await overOnItsLine(doors, vault, d.coin.nonce, d.claim);
  return { state: 'never-landed' };
}

/** Whether the chain took a kept deposit's own transaction and refused the deposit in it. */
async function refusedByTheChain(doors: DepositSettlingDoors, vault: Hex, d: DepositInFlight): Promise<boolean> {
  if (d.transaction === undefined) return false;
  const own = await ownCallOnChain(doors, vault, { transaction: d.transaction, entryPoints: [A_PRIVATE_DEPOSIT] });
  return own.of === 'refused';
}
