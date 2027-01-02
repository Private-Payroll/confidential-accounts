/** Why the company's roster was not read on this device, and the note a refused read leaves in the console report. */
import type { RosterWitnesses } from 'vaults-core/core/roster-record.js';
import type { Account } from 'vaults-core/core/types.js';
import type { RecordsHeld } from 'vaults-core/midnight/records-held.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';

import { notePreparing } from './read-bound.js';
import type { directoryHere } from './vault-page-doors.js';

/** The fixed sentence for an account the service served that is not one: no signer is read from it. */
export const ACCOUNT_NOT_READ =
  "The service's answer for this company's account is not an account, so this device read none of its signers. " +
  "Reload the page; if it happens again, the service is not serving the company's records.";

/** The fixed sentence for a company that has never filed its signers as a roster record: its signers are not read. */
export const NO_ROSTER_RECORD =
  "This company's signers have never been filed as a record a seat signed, so this device does " +
  'not read them. A signer of the company opens it on their own device to file them.';

/** One read of a roster version with everything it was held to: what the next version filed from here is built from. */
export interface RosterReadHeld {
  readonly here: Awaited<ReturnType<typeof directoryHere>>;
  readonly roster: SealedCompanyRecord;
  /** Whether the version is refused for who filed it: then nothing its entries do not bind is taken from it (`carriedHere`). */
  readonly refusedForItsFiler: boolean;
  readonly opened: Account;
  readonly witnesses: RosterWitnesses;
  readonly waited: ReadonlySet<string>;
}

/**
 * Which check of the company's signers refused, as a code a log can carry: the message may name what the service
 * served, so only this code, the classes of what stopped it and the code of a filer's reason are ever logged.
 */
export const ROSTER_CHECK = {
  noAccount: 'no-account',
  noRoster: 'no-roster',
  notOpened: 'roster-not-opened',
  filerNotChecked: 'filer-not-checked',
  filerNotBelieved: 'filer-not-believed',
  seatUnnamed: 'seat-unnamed',
  chainUnread: 'chain-unread',
  seatingRefused: 'seating-refused'
} as const;
type RosterCheck = (typeof ROSTER_CHECK)[keyof typeof ROSTER_CHECK];

/** Why the company's roster was not read on this device. Nothing was shown from it. */
export class RosterNotBelieved extends Error {
  /**
   * The read that a next version filed from here builds on. Set only when this version is refused for who filed it, or
   * for leaving out a seat the chain holds that nobody is waiting to admit; null for every other refusal.
   */
  readonly followable: RosterReadHeld | null;
  /**
   * Set only when this seat itself filed and signed the version, it is newer than any the company's records name, and
   * it was never entered in them. This seat lifts the refusal by entering it again (`rosterHere`).
   */
  readonly ownUnentered: OwnUnentered | null;
  /** The check that refused, or null where the refusal was made outside the checks named in `ROSTER_CHECK`. */
  readonly check: RosterCheck | null;
  /**
   * The class of each thing that stopped the check: the error opening the roster or reading the directory threw, or,
   * for a seat left out, what kept each waiting request from being read as waited for. Names only, never a message.
   */
  readonly stoppedBy: readonly string[];
  /**
   * For a roster refused for its filer, the code of the reason (`FilingRefusal`): a fixed word such as `no-entry` or
   * `newer-withheld`, never the reason's sentence. Null for every other refusal.
   */
  readonly because: string | null;
  /**
   * For a roster refused for its filer, the company's records as that read held them. Another seat's device checks the
   * version's own entry against them before entering it (`carriedEntriesEntered`). Null for every other refusal.
   */
  readonly records: RecordsHeld | null;
  constructor(
    why: string,
    followable: RosterReadHeld | null = null,
    ownUnentered: OwnUnentered | null = null,
    said: {
      readonly check?: RosterCheck;
      readonly stoppedBy?: readonly string[];
      readonly because?: string;
      readonly records?: RecordsHeld;
    } = {}
  ) {
    super(why);
    this.name = 'RosterNotBelieved';
    this.followable = followable;
    this.ownUnentered = ownUnentered;
    this.check = said.check ?? null;
    this.stoppedBy = said.stoppedBy ?? [];
    this.because = said.because ?? null;
    this.records = said.records ?? null;
  }
}

/** The class of a thing thrown, for a log: its name, never its message. */
export const classOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

/** The service served something for the company's account that is not one: no signer is read, and the step stops. */
export class AccountNotServed extends Error {
  constructor(options: { cause: unknown }) {
    super(ACCOUNT_NOT_READ, options);
    this.name = 'AccountNotServed';
  }
}

/** The companies this page has already said have no account on the network yet, so each is said once. */
const saidNoAccount = new Set<string>();

/**
 * Reads a company's signers, writing a refusal's check, class, stop classes and reason code to the console report first.
 * Never the message, which can carry what the service served; a company with no account yet is said once per `about`.
 */
export const signersCheckNoted = async <T>(read: () => Promise<T>, about?: string): Promise<T> => {
  try {
    return await read();
  } catch (e) {
    const said = e instanceof RosterNotBelieved ? e : null;
    if (said?.check === ROSTER_CHECK.noAccount) {
      if (about === undefined || !saidNoAccount.has(about)) {
        if (about !== undefined) saidNoAccount.add(about);
        notePreparing(
          "checking the company's signers: not checked, because the company has no account on the network yet"
        );
      }
      throw e;
    }
    const at = said === null ? 'stopped' : `refused at ${said.check ?? 'a check it does not name'}`;
    const stopped = said === null || said.stoppedBy.length === 0 ? '' : `; stopped by ${said.stoppedBy.join(', ')}`;
    const because = said === null || said.because === null ? '' : `; because ${said.because}`;
    notePreparing(`checking the company's signers: ${at} (${classOf(e)})${stopped}${because}`);
    throw e;
  }
};

/** A roster version this seat filed that the company's records never named: the version, and whether nothing is anchored yet. */
export interface OwnUnentered {
  readonly roster: SealedCompanyRecord;
  readonly nothingAnchored: boolean;
}
