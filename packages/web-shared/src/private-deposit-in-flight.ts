/** A private deposit on its way: what this device keeps of it, when it can no longer land, and its failures. */
import type { RecordsOfOne } from 'midnight-identity/store';
import type { Hex } from 'vaults-core/core/crypto.js';
import { mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';

import type { AfterRefusal } from './deposit-ends.js';
import { type InFlightOpener, type KeptOnThisDevice, sealedOnThisDevice } from './in-flight-on-this-device.js';
import { timeShown } from './vault-step-reads.js';

/** A deposit this device may have handed over and has not yet seen land: it names the coin, so it is kept only here, sealed. */
export interface DepositInFlight {
  readonly coin: { readonly nonce: Hex; readonly token: Hex; readonly value: string };
  /** When this was written, in milliseconds. */
  readonly recordedAt: number;
  /** When the deposit can no longer land, epoch ms, read from its own call; a record without one is given the longest life. */
  readonly timeToLive?: number;
  /** The finished transaction (base64), kept before anybody is asked to pay its fee; absent while it has not left the wallet. */
  readonly transaction?: string;
  /** The person was shown how it ended, so another deposit may follow it; absent, none does. */
  readonly told?: true;
}

/** One deposit in flight per vault on this device, changed or forgotten only under the claim it was kept with. */
export type DepositsInFlight = KeptOnThisDevice<DepositInFlight>;

/**
 * The longest a deposit can take to land: the hour its call lives (`ttlOneHour`) plus a quarter for the time from its
 * journal line to its build. Past this, a deposit the chain does not hold never will.
 */
export const DEPOSIT_TIME_TO_LIVE_MS = 75 * 60_000;

/**
 * When a deposit can no longer land, as a person is told it: its own transaction's end with the margin, or for a record
 * that kept none, the longest any deposit lives from when it was kept.
 */
export const depositLandsBy = (d: Pick<DepositInFlight, 'recordedAt' | 'timeToLive'>): number =>
  mayLandUntil(d.timeToLive ?? d.recordedAt + DEPOSIT_TIME_TO_LIVE_MS);

/** Where this person's deposits on their way from this device are kept. */
export const depositsInFlight = (records: RecordsOfOne, me: InFlightOpener): DepositsInFlight =>
  sealedOnThisDevice<DepositInFlight>(records, me, 'deposit', depositLandsBy);

/** When a deposit the journal names can no longer land, from its line's time; a line with no readable time is past it. */
export const journalledDepositLandsBy = (attemptedAt: unknown): number => {
  const at = typeof attemptedAt === 'string' ? Date.parse(attemptedAt) : Number.NaN;
  return Number.isFinite(at) ? depositLandsBy({ recordedAt: at }) : Number.NEGATIVE_INFINITY;
};

/** The deposit may have been sent and the vault does not hold it yet: the money may have moved. Its record is kept. */
export class DepositNotYetSeen extends Error {
  constructor(
    readonly vault: Hex,
    readonly until: number,
    why?: string,
    options?: ErrorOptions
  ) {
    super(
      `the deposit may have been sent and has not reached the vault yet${why === undefined ? '' : ` (${why})`}. It may ` +
        `still arrive until ${timeShown(until)}; if it has not by then, it never will and no money moved. Do not put the ` +
        'same money in again to replace it: if both arrive, the vault holds both.',
      options
    );
    this.name = 'DepositNotYetSeen';
  }
}

/** The deposit is in the vault and its record could not be written; it stays kept, and the next one asked for writes it. */
export class DepositLandedNotYetRecorded extends Error {
  constructor(
    readonly vault: Hex,
    options?: ErrorOptions
  ) {
    super(
      "the deposit is in the vault, and this wallet could not write it into the vault's record yet, so it cannot be " +
        'used for a payment yet. Do not put the same money in again.',
      options
    );
    this.name = 'DepositLandedNotYetRecorded';
  }
}

/** An earlier deposit from this browser can still arrive, so no coin is chosen. `unread`: held until the chain can be read. */
export class DepositStillInFlight extends Error {
  constructor(
    readonly vault: Hex,
    readonly until: number,
    readonly unread = false
  ) {
    const at = timeShown(until);
    super(
      'an earlier deposit into this vault from this browser has not reached the vault yet, and can still arrive until ' +
        `${at}. Nothing new was prepared or sent. ` +
        (unread
          ? 'The chain could not be read just now, so this deposit stays held until it can be. Try again in a minute.'
          : `Try again after ${at}: if the earlier deposit has arrived by then, it is recorded first; if it has not, it ` +
            'never will, and your new deposit goes ahead.')
    );
    this.name = 'DepositStillInFlight';
  }
}

/** An earlier deposit was found ended as this one began, before the person was told of it, so this one stops. */
export class EarlierDepositEnded extends Error {
  readonly nothingWasSent = true as const;
  constructor(
    readonly vault: Hex,
    readonly arrived: boolean
  ) {
    super(
      (arrived
        ? 'your earlier deposit into this vault has just been found: it arrived. '
        : 'your earlier deposit into this vault never arrived, and now it never will: that money did not move. ') +
        'So this one stopped before anything was built, and nothing was sent. Ask for it again if you still want to put ' +
        'more in.'
    );
    this.name = 'EarlierDepositEnded';
  }
}

/** An earlier deposit arrived and its record could not be written before this one, so nothing of this one was built; why it
 * could not is the cause alone, never words for the person. */
export class EarlierDepositNotRecorded extends Error {
  readonly nothingWasSent = true as const;
  constructor(
    readonly vault: Hex,
    options?: ErrorOptions
  ) {
    super(
      "your earlier deposit is in the vault, and this wallet could not write it into the vault's record yet. " +
        "A vault's record is written one deposit at a time, so nothing new was built or " +
        'sent and no more money moved. Try again in a minute: the earlier one is recorded first.',
      options
    );
    this.name = 'EarlierDepositNotRecorded';
  }
}

/** Another tab of this browser started a deposit into this vault; only one is kept on its way per vault. */
export class DepositStartedElsewhere extends Error {
  readonly nothingWasSent = true as const;
  constructor(readonly vault: Hex) {
    super(
      'another deposit into this vault started in another tab or window of this browser a moment ago, so this one ' +
        'stopped. Nothing was sent and no money moved. Wait a minute and try again: your wallet then tells you if that ' +
        'deposit is still on its way.'
    );
    this.name = 'DepositStartedElsewhere';
  }
}

/** A deposit refused before anything is read or chosen: what it names is not a vault's address. */
export class NotAVaultAddress extends Error {
  readonly nothingWasSent = true;
  constructor(readonly named: string) {
    super("this is not a vault's address, so no money goes in.");
    this.name = 'NotAVaultAddress';
  }
}

/** The deposit never left this wallet, or the network refused it at its door with no fee payer asked: no money moved. */
export class DepositNotSent extends Error {
  readonly nothingWasSent = true as const;
  constructor(
    readonly vault: Hex,
    why: string,
    options?: ErrorOptions
  ) {
    super(`the deposit was not sent, so no money moved (${why}). You can put money in again now.`, options);
    this.name = 'DepositNotSent';
  }
}

/** The chain took the deposit's transaction and refused the deposit itself, so nothing went into the vault and it is over. */
export class DepositRefusedOnChain extends Error {
  constructor(
    readonly vault: Hex,
    readonly transactionHash: string,
    /** What the vault does now, and what to do about it in words: nothing where that could not be read. */
    readonly after: { readonly vault: AfterRefusal; readonly says: string | null }
  ) {
    super(
      `the chain refused this deposit (${transactionHash}), so nothing went into the vault. Its network fee may have ` +
        `been spent.${after.says === null ? '' : ` ${after.says}`}`
    );
    this.name = 'DepositRefusedOnChain';
  }
}

/** The built deposit could land after every check says it never will, or its time to live cannot be read, so it was not sent. */
export class DepositMayOutliveItsWindow extends Error {
  readonly nothingWasSent = true as const;
  constructor(readonly vault: Hex) {
    super(
      'the deposit was not sent and no money moved: the transaction built for it could still have arrived after ' +
        'this wallet would say it never will. You can put money in again now.'
    );
    this.name = 'DepositMayOutliveItsWindow';
  }
}

/** The wallet finished another private deposit than the one this device built, so it was not sent and no money moved. */
export class DepositNotAsBuilt extends DepositNotSent {
  constructor(vault: Hex, why: string) {
    super(vault, `the deposit the wallet finished is not the one this device built: ${why}`);
    this.name = 'DepositNotAsBuilt';
  }
}
