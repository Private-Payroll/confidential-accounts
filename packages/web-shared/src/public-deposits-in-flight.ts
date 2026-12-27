/** The public deposits this device may have sent into a vault and has not seen end: kept as one list for each vault. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { canNoLongerLand, mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { PUBLIC_DEPOSIT_ENTRY } from 'vaults-core/midnight/public-deposit-call.js';

import { refusedBeforeSending } from './hand-over.js';
import type { KeptOnThisDevice } from './in-flight-on-this-device.js';
import { ownCallOnChain, type OwnCallSeen } from './own-call-on-chain.js';
import type { ChainHereDoors } from './vault-doors.js';
import { chainTimeHere } from './vault-step-reads.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** One public deposit this device may have handed over: what it puts in, its finished bytes, and when it can no longer land. */
export interface PublicDepositInFlight {
  readonly token: Hex;
  /** In the token's smallest unit, decimal. */
  readonly value: string;
  /** The finished transaction (base64), before any fee: the chain is asked for it by its own identifiers. */
  readonly transaction: string;
  /** When it can no longer land, epoch ms, read from its own bytes. */
  readonly timeToLive: number;
}

/** A vault's public deposits on their way from here; a list that is empty says there is none. */
export interface PublicDepositsKept {
  readonly deposits: readonly PublicDepositInFlight[];
}

/** One list for each vault on this device, changed only under the claim it was read with. */
export type PublicDepositsInFlight = KeptOnThisDevice<PublicDepositsKept>;

/** When a public deposit can no longer land, as a person is told it. */
export const publicDepositLandsBy = (d: Pick<PublicDepositInFlight, 'timeToLive'>): number =>
  mayLandUntil(d.timeToLive);

/** How many times a list another tab changed meanwhile is read and changed again. */
const ATTEMPTS = 5;

/** Changes a vault's list as it stands at each attempt, so no change another tab made is lost; false when it never could. */
async function listChanged(
  inFlight: PublicDepositsInFlight,
  vault: Hex,
  change: (now: readonly PublicDepositInFlight[]) => readonly PublicDepositInFlight[]
): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const there = await inFlight.get(vault);
    const next = { deposits: change(there?.deposits ?? []) };
    const claim = there === null ? await inFlight.claim(vault, next) : await inFlight.reclaim(vault, there.claim, next);
    if (claim !== null) return true;
  }
  return false;
}

/** Adds one to the vault's list. @throws `nothingWasSent` when it could not be kept, so it is not sent */
export async function publicDepositKept(
  inFlight: PublicDepositsInFlight,
  vault: Hex,
  deposit: PublicDepositInFlight
): Promise<void> {
  if (await listChanged(inFlight, vault, (now) => [...now, deposit])) return;
  throw refusedBeforeSending(
    new Error(
      "this browser could not keep its record of the deposit, because other windows were changing it, so it wasn't sent " +
        'and no money moved. Try again in a minute.'
    )
  );
}

/** Takes ended deposits off the vault's list; one that could not be taken off is settled by the next look. */
export async function publicDepositsLetGo(
  inFlight: PublicDepositsInFlight,
  vault: Hex,
  ended: ReadonlySet<string>
): Promise<void> {
  if (ended.size === 0) return;
  await Promise.allSettled([listChanged(inFlight, vault, (now) => now.filter((d) => !ended.has(d.transaction)))]);
}

/** What settling a vault's public deposits reads. */
export interface PublicDepositsSettlingDoors {
  readonly account: ChainHereDoors['account'];
  readonly indexer: ChainHereDoors['indexer'];
  readonly builder: Pick<VaultBuilderClient, 'vaultCallOnChain' | 'accountPresence'>;
  readonly publicInFlight: PublicDepositsInFlight;
}

/** A public deposit kept here, and how it ended as the chain shows it. */
export interface EarlierPublicDeposit {
  readonly deposit: PublicDepositInFlight;
  /** `not-told`: past its end, and the network lists it without a result this can read. */
  readonly now: 'arrived' | 'never-arrived' | 'may-arrive' | 'not-told';
}

/** Only a chain that lists nothing of it says a deposit past its end never arrived; one listed and not readable holds. */
const howItEnded = (seen: OwnCallSeen['of'], past: boolean): EarlierPublicDeposit['now'] => {
  if (seen === 'landed') return 'arrived';
  if (seen === 'refused' || (seen === 'not-seen' && past)) return 'never-arrived';
  return seen === 'not-known' && past ? 'not-told' : 'may-arrive';
};

/**
 * What became of each of the vault's public deposits kept here; nothing is let go. One never arrived when the chain
 * refused it, or when a block past its end was read first and the chain, asked after it, shows nothing of it.
 */
export async function earlierPublicDepositsHere(
  doors: PublicDepositsSettlingDoors,
  vault: Hex
): Promise<readonly EarlierPublicDeposit[]> {
  const kept = (await doors.publicInFlight.get(vault))?.deposits ?? [];
  if (kept.length === 0) return [];
  /* The time first, then each deposit: one the later look does not show had ended before that look. */
  const blockTime = await chainTimeHere(doors, vault);
  const found: EarlierPublicDeposit[] = [];
  for (const deposit of kept) {
    const seen = await ownCallOnChain(doors, vault, {
      transaction: deposit.transaction,
      entryPoints: [PUBLIC_DEPOSIT_ENTRY]
    });
    const past = blockTime !== null && canNoLongerLand(deposit.timeToLive, blockTime);
    found.push({ deposit, now: howItEnded(seen.of, past) });
  }
  return found;
}
