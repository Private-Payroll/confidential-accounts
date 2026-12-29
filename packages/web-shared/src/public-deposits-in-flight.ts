/** The public deposits this device may have sent into a vault and has not seen end: kept as one list for each vault. */
import { aDayPast, type RecordsOfOne } from 'midnight-identity/store';
import type { Hex } from 'vaults-core/core/crypto.js';
import { canNoLongerLand, mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { PUBLIC_DEPOSIT_ENTRY } from 'vaults-core/midnight/public-deposit-call.js';

import { refusedBeforeSending } from './hand-over.js';
import { type InFlightOpener, type KeptOnThisDevice, sealedOnThisDevice } from './in-flight-on-this-device.js';
import { ownCallOnChain, type OwnCallSeen } from './own-call-on-chain.js';
import { DepositStartedElsewhere } from './private-deposit-in-flight.js';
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
  /** It ended and the person knows how. It stays until its day, so a press begun before it ended still finds it. */
  readonly over?: true;
}

/** A vault's public deposits on their way from here; there is no list where there is none. */
export interface PublicDepositsKept {
  readonly deposits: readonly PublicDepositInFlight[];
}

/** One list for each vault on this device, changed in one step with the look at it. */
export type PublicDepositsInFlight = KeptOnThisDevice<PublicDepositsKept>;

/** When a public deposit can no longer land, as a person is told it. */
export const publicDepositLandsBy = (d: Pick<PublicDepositInFlight, 'timeToLive'>): number =>
  mayLandUntil(d.timeToLive);

/** Where this person's public deposits on their way from this device are kept. */
export const publicDepositsInFlight = (records: RecordsOfOne, me: InFlightOpener): PublicDepositsInFlight =>
  sealedOnThisDevice<PublicDepositsKept>(records, me, 'public-deposit', ({ deposits }) =>
    Math.max(...deposits.map(publicDepositLandsBy))
  );

/** The list without those that are over and past their day: no press begun before they ended is still to come. */
const stillCounted = (deposits: readonly PublicDepositInFlight[]): readonly PublicDepositInFlight[] =>
  deposits.filter((d) => d.over !== true || Date.now() <= aDayPast(publicDepositLandsBy(d)));

/** A vault's list with these in it, or none when nothing is left. */
const listOf = (deposits: readonly PublicDepositInFlight[]): PublicDepositsKept | null =>
  deposits.length === 0 ? null : { deposits };

/**
 * Adds one to the vault's list, in the transaction that looks at the list once more.
 *
 * @param shown the transactions in the list as it was when the person was asked, those that are over among them
 * @throws DepositStartedElsewhere when the list holds any other, ended or not, so this one is not sent
 */
export async function publicDepositKept(
  inFlight: PublicDepositsInFlight,
  vault: Hex,
  deposit: PublicDepositInFlight,
  shown: ReadonlySet<string>
): Promise<void> {
  const added = inFlight.change(vault, (there) => {
    const now = stillCounted(there?.deposits ?? []);
    if (now.some((d) => !shown.has(d.transaction))) throw new DepositStartedElsewhere(vault);
    return { deposits: [...now, deposit] };
  });
  await added.catch((e: unknown) => {
    throw refusedBeforeSending(e instanceof Error ? e : new Error(String(e)));
  });
}

/** Changes the list after a deposit's end; one that could not be changed is settled by the next look. */
const afterItsEnd = (changed: Promise<void>): Promise<void> =>
  changed.catch((cause: unknown) => {
    console.warn('A public deposit that ended was left on this device as it was.', cause);
  });

/** Marks ended deposits as over: nobody is told of them again, and a press that was not shown them still stops. */
export async function publicDepositsOver(
  inFlight: PublicDepositsInFlight,
  vault: Hex,
  ended: ReadonlySet<string>
): Promise<void> {
  if (ended.size === 0) return;
  await afterItsEnd(
    inFlight.change(vault, (there) =>
      listOf(
        stillCounted(there?.deposits ?? []).map((d) => (ended.has(d.transaction) ? { ...d, over: true as const } : d))
      )
    )
  );
}

/** Takes off the list a deposit that never left this wallet. */
export const publicDepositNeverLeft = (
  inFlight: PublicDepositsInFlight,
  vault: Hex,
  transaction: string
): Promise<void> =>
  afterItsEnd(
    inFlight.change(vault, (there) => listOf((there?.deposits ?? []).filter((d) => d.transaction !== transaction)))
  );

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
  /** `not-told`: past its end, and the network lists it without a result this can read. `over`: the person knows how. */
  readonly now: 'arrived' | 'never-arrived' | 'may-arrive' | 'not-told' | 'over';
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
  const over = kept.filter((d) => d.over === true).map((deposit) => ({ deposit, now: 'over' as const }));
  if (over.length === kept.length) return over;
  /* The time first, then each deposit: one the later look does not show had ended before that look. */
  const blockTime = await chainTimeHere(doors, vault);
  const found: EarlierPublicDeposit[] = [...over];
  for (const deposit of kept.filter((d) => d.over !== true)) {
    const seen = await ownCallOnChain(doors, vault, {
      transaction: deposit.transaction,
      entryPoints: [PUBLIC_DEPOSIT_ENTRY]
    });
    const past = blockTime !== null && canNoLongerLand(deposit.timeToLive, blockTime);
    found.push({ deposit, now: howItEnded(seen.of, past) });
  }
  return found;
}
