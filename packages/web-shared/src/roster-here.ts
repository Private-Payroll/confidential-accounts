/**
 * The company's roster (who holds a seat, their keys, leaf and vault keys) read and filed from this seat's own device.
 * Any seat files the roster whole, so each entry is believed only on its own signer's witnesses, never on who filed it.
 */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';

import { openAccount } from '../../../src/core/account.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import { SERVED, servedOr, servedProposalsOf } from '../../../src/core/company-records-served.js';
import { type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { FOUNDING_KEY_EPOCH, foundingStateRefusal, stateRecordId } from '../../../src/core/founding-state.js';
import {
  believedSigners,
  foundingRosterRefusal,
  oneEntryPerSeat,
  openRoster,
  type RefusedEntry,
  ROSTER_ID,
  type RosterWitnesses,
  seatsNotBelieved,
  seatsStaying as stayingIn
} from '../../../src/core/roster-record.js';
import type { Account, SealedAccount, Signer } from '../../../src/core/types.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { companyRecordEntry, type ManifestEntryBody, recordKeyOf } from '../../../src/midnight/record-manifest.js';
import { heldStandingOf } from '../../../src/midnight/records-held.js';
import {
  fromCompanyWire,
  type SealedCompanyRecord,
  verifiedCompanyFiler
} from '../../../src/midnight/sealed-record-wire.js';
import { companyRecordKey, filingRefusalOf } from '../../../src/midnight/seat-directory.js';
import { carriedEntriesEntered } from './carried-entries-entered.js';
import { keysByPurpose } from './keys-by-purpose.js';
import type { RecordsEntered } from './record-entered-here.js';
import { leftHere, pastItsBoundaryHere } from './record-refused-here.js';
import { boundFrom, carriedOn } from './roster-entries-carried.js';
import { provedSeatsOf, rosterFilerJudged } from './roster-filer-here.js';
import {
  ACCOUNT_NOT_READ,
  AccountNotServed,
  classOf,
  NO_ROSTER_RECORD,
  type OwnUnentered,
  ROSTER_CHECK,
  RosterNotBelieved,
  type RosterReadHeld,
  signersCheckNoted
} from './roster-not-believed.js';
import { type ProposalOpened, refuseASeatLeftOut, seatsWaitedFor, unnamedIn } from './roster-seat-left-out.js';
import { rosterServiceOf, type RosterViewHeld } from './roster-through-the-view.js';
import { directoryHere, type DirectoryHereDeps, filingRefusalCodeOf } from './vault-page-doors.js';

export {
  ACCOUNT_NOT_READ,
  AccountNotServed,
  NO_ROSTER_RECORD,
  provedSeatsOf,
  ROSTER_CHECK,
  RosterNotBelieved,
  signersCheckNoted
};
export type { RosterReadHeld };

/** What reading and filing the roster from this device needs. */
export interface RosterDoors {
  readonly accountId: string;
  /** The company's keys as this device holds them (`companyKeyHere`); a bare key is the one key of a company never changed. */
  readonly viewingKey: KeysHeld;
  /** This seat's filing key: the one its directory entry names. */
  readonly signingSecret: Hex;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
  /** What this device reads, afresh for each read, to believe the roster and each entry in it. */
  readonly reads: RosterReads;
  /** The one filing call, bound to this company and this seat: a roster filed here is entered in the company's records. */
  readonly entered: RecordsEntered;
  /** The account's commitment to an address from its coin key and a salt, to admit a seat taken by address. */
  readonly commitments?: { inviteAddressOf(coinPublicKey: Hex, salt: Hex): Hex };
  /** The step's or screen's view of the company: every read and write of the roster goes through it. */
  readonly view: RosterViewHeld;
}

/**
 * What a roster is believed against: directory filings, the chain as the person's wallet reads it, the anchored records
 * and the leaf this device makes of each opening. Nothing believed before is kept: the anchor refuses older bytes.
 */
export type RosterReads = Pick<DirectoryHereDeps, 'filings' | 'holders' | 'anchored' | 'leaves' | 'retiredOnChain'> &
  Partial<Pick<DirectoryHereDeps, 'invitedSeats' | 'proposalIdentity'>>;

/** The company as this device believes it; no committee or reader list is built while `notBelieved` is not empty. */
export type BelievedAccount = Account & {
  readonly notBelieved: readonly string[];
  readonly attesting?: readonly Signer[];
};

/** The roster as this device read it: the believed company, every entry as filed, its version, and the entries not believed. */
interface RosterRead {
  /** The company with only the entries this device believes, and those waiting for a seat. */
  readonly account: BelievedAccount;
  /** Every entry as the version was filed. Never shown. */
  readonly opened: Account;
  /** The version read: a version filed from here is filed above it. */
  readonly version: number;
  readonly refused: readonly RefusedEntry[];
  /** What each entry was held to on this read, for a change made here to be held to the same. */
  readonly witnesses: RosterWitnesses;
  /** What this read was held to, for the next version filed from here. */
  readonly held: RosterReadHeld;
}

/**
 * Every seat an active entry of the believed roster names, whether or not it has filed its own directory entry: a change
 * of the company's key waits until each can be given a copy. For a change of the key only.
 */
const seatsAdmittedIn = (read: Pick<RosterRead, 'opened'>): ReadonlySet<string> =>
  new Set(
    read.opened.signers
      .filter((x) => x.status === 'active' && typeof x.leafCommitment === 'string')
      .map((x) => x.leafCommitment!.toLowerCase())
  );

/** The seats the roster admitted (`seatsAdmittedIn`), read afresh: throws when the roster is not believed. */
export async function seatsAdmittedHere(
  sealed: Parameters<typeof rosterBelievedHere>[0],
  viewingKey: KeysHeld,
  d: Parameters<typeof rosterBelievedHere>[2]
): Promise<ReadonlySet<string>> {
  return seatsAdmittedIn(await rosterBelievedHere(sealed, viewingKey, d));
}

/** The roster's key as a seat's boundary counts it, and as the company's anchored records list its versions. */
const ROSTER_BOUNDARY_KEY = companyRecordKey('roster', ROSTER_ID);
const ROSTER_RECORD_KEY = recordKeyOf({ store: 'company', kind: 'roster', id: ROSTER_ID });

/**
 * Whether the seat whose filing key is `filer` may not file version `version` of the roster, as this read believes the
 * directory; the one rule a roster's filer is judged by here, as every other record's is (`refusalHere`).
 */
export const filerRefusedHere = (
  here: Awaited<ReturnType<typeof directoryHere>>,
  filer: string,
  version: number
): boolean => {
  const key = filer.toLowerCase() as Hex;
  const seat = here.dir.seats.find((x) => x.signingKey.toLowerCase() === key);
  if (seat !== undefined && here.another.has(seat.seat)) return true;
  if (pastItsBoundaryHere(here, key, ROSTER_BOUNDARY_KEY, version) !== null) return true;
  /* A seat that left has its anchored version judged by its boundary alone; anything it has not anchored is refused. */
  const anchoredLeft =
    leftHere(here, key) &&
    (here.records.history.get(ROSTER_RECORD_KEY) ?? []).some((x) => x.version === version && x.filedBy === key);
  return !anchoredLeft && filingRefusalOf(here.dir, here.holders, key, 'roster', ROSTER_BOUNDARY_KEY) !== null;
};

/**
 * Whether a version is refused only for who filed it, read from the records and the directory, never a refusal's words.
 * A version they show withheld, changed or passed over is the service's doing, and is never followed.
 */
const refusedForItsFilerOnly = (
  here: Awaited<ReturnType<typeof directoryHere>>,
  roster: SealedCompanyRecord
): boolean => {
  const filer = verifiedCompanyFiler(roster);
  if (filer === null || !filerRefusedHere(here, filer, roster.version)) return false;
  const s = heldStandingOf(here.records, companyRecordEntry(roster), filer);
  return (
    ((s.standing === 'not-yet-anchored' && s.version === roster.version) || s.standing === 'not-entered') &&
    s.newest <= roster.version
  );
};

/**
 * This seat's own roster filing the company's records never named (its entry lost on the way), or null; every device
 * refuses it and none can follow an older one, so this seat enters it again. Read from the records, never a refusal.
 */
const ownFilingNeverEntered = (
  here: Awaited<ReturnType<typeof directoryHere>>,
  roster: SealedCompanyRecord,
  own: { readonly signingPublicKey: string } | null
): OwnUnentered | null => {
  const filer = verifiedCompanyFiler(roster);
  if (
    roster.version === 1 ||
    own === null ||
    filer === null ||
    filer.toLowerCase() !== own.signingPublicKey.toLowerCase()
  )
    return null;
  const s = heldStandingOf(here.records, companyRecordEntry(roster), filer);
  if (s.standing !== 'not-entered' || s.newest >= roster.version) return null;
  return { roster, nothingAnchored: here.records.reached.seq < 0 && here.records.stopped === null };
};

/** Whether the company's records hold `rec` as that version, entered under the key that signed it: anchored or not yet. */
const heldAsFiled = (here: Awaited<ReturnType<typeof directoryHere>>, rec: SealedCompanyRecord): boolean => {
  const filer = verifiedCompanyFiler(rec);
  if (filer === null) return false;
  const s = heldStandingOf(here.records, companyRecordEntry(rec), filer);
  return (
    (s.standing === 'anchored' || s.standing === 'older-than-anchored' || s.standing === 'not-yet-anchored') &&
    s.version === rec.version
  );
};

/**
 * The company's roster as this device believes it, from its filed record only; refused whole, so nothing is built from it,
 * when it leaves out a seat the chain holds that nobody invited waits for.
 * @throws {RosterNotBelieved} with `NO_ROSTER_RECORD` for a company never filed as a roster, or the check that refused.
 */
export async function rosterBelievedHere(
  sealed: SealedAccount & { readonly roster?: SealedCompanyRecord | null },
  viewingKey: KeysHeld,
  d: {
    readonly accountId: string;
    readonly label: CompanyLabel;
    readonly account: AccountAddress;
    readonly reads: RosterReads;
    /** This device's own signing key, and its own roster entry where it knows it. */
    readonly own?: { readonly signerId?: string | null; readonly signingPublicKey: string } | null;
    /**
     * The company's proposals as the service serves them, for the invitation that seated each seat waiting for its
     * signer. Without it a seat is waited for only through its answer in the inbox.
     */
    readonly proposals?: () => Promise<readonly ProposalOpened[]>;
  }
): Promise<RosterRead> {
  const roster = sealed.roster ?? null;
  if (roster === null) throw new RosterNotBelieved(NO_ROSTER_RECORD, null, null, { check: ROSTER_CHECK.noRoster });
  let opened: Account;
  try {
    opened = openAccount(sealed, viewingKey, roster);
  } catch (e) {
    throw new RosterNotBelieved(
      "This device cannot open the company's roster with the key it holds. Reload the page and try again.",
      null,
      null,
      { check: ROSTER_CHECK.notOpened, stoppedBy: [classOf(e)] }
    );
  }
  let read: Awaited<ReturnType<typeof directoryHere>>;
  try {
    /* The statements are taken below from the entries this device believes, never from the roster as filed. */
    read = await directoryHere(
      { accountId: d.accountId, label: d.label, viewingKey, ...d.reads, attested: async () => [] },
      {
        records: [{ store: 'company', kind: 'roster', id: ROSTER_ID }],
        founding: roster.version === 1
      }
    );
  } catch (e) {
    throw new RosterNotBelieved(
      `This device could not check who filed the company's roster (${messageOf(e)}). Reload the page and try again.`,
      null,
      null,
      { check: ROSTER_CHECK.filerNotChecked, stoppedBy: [classOf(e)] }
    );
  }
  const { witnesses, believed, refused, attesting, here, why } = rosterFilerJudged(opened, read, roster, d);
  /* Every seat the chain holds is in the roster, or waited for by someone the company invited to it. */
  const stopped: string[] = [];
  const waited = await seatsWaitedFor(
    sealed,
    viewingKey,
    {
      seats: witnesses.directory,
      onTheChain: read.holders.seats,
      leaves: d.reads.leaves,
      ...(d.reads.invitedSeats === undefined ? {} : { invitedSeats: d.reads.invitedSeats })
    },
    read.dir.seats,
    d.proposals,
    stopped
  );
  const held: RosterReadHeld = { here, roster, refusedForItsFiler: false, opened, witnesses, waited };
  if (why !== null) {
    throw new RosterNotBelieved(
      `This device does not believe the company's roster it was given (${why}).`,
      roster.version !== 1 && refusedForItsFilerOnly(here, roster) ? { ...held, refusedForItsFiler: true } : null,
      ownFilingNeverEntered(here, roster, d.own ?? null),
      { check: ROSTER_CHECK.filerNotBelieved, because: filingRefusalCodeOf(why), records: here.records }
    );
  }
  refuseASeatLeftOut(opened, witnesses, waited, stopped, held, read);
  return {
    account: { ...opened, signers: believed, attesting, notBelieved: seatsNotBelieved(believed, stayingIn(witnesses)) },
    opened,
    version: roster.version,
    refused,
    witnesses,
    held
  };
}

/** Why the roster was not read or not filed from this device. Nothing was filed. */
export class RosterNotFiled extends Error {
  constructor(why: string) {
    super(`${why} Nothing was filed.`);
    this.name = 'RosterNotFiled';
  }
}

/** The roster to change from here: the read it rests on, and the company as the next version filed from here carries it. */
interface RosterHere extends RosterRead {
  readonly sealed: SealedAccount;
  /** Every entry the next version filed from here carries (`carriedHere`), and those waiting for a seat. Never shown. */
  readonly carried: Account;
  /** The version every device refuses that this read follows, and why it is refused; null when the newest is believed. */
  readonly followed: { readonly version: number; readonly why: string } | null;
}

/**
 * The seated entries the next version filed from here carries, and the version it goes above: every entry read but one
 * refused for good, so every device carries the same ones. A version refused for its filer binds only via `boundFrom`.
 */
const carriedHere = async (
  d: RosterDoors,
  held: RosterReadHeld,
  followed: boolean
): Promise<{ readonly signers: Signer[]; readonly above: number }> => {
  const seated = held.opened.signers.filter((s) => s.status === 'active');
  let signers = seated.filter((s) => carriedOn(s, held.witnesses));
  let unnamed = unnamedIn(signers, stayingIn(held.witnesses), held.waited);
  let above = held.roster.version;
  const activeIn = (rec: SealedCompanyRecord) =>
    openRoster(rec, keysByPurpose(d.viewingKey).at(rec.keyEpoch)).signers.filter(
      (s) => s.status === 'active' && carriedOn(s, held.witnesses)
    );
  if (followed || unnamed.length > 0) {
    const answer = await rosterServiceOf(d).rosterVersions();
    const versions: unknown =
      typeof answer === 'object' && answer !== null && 'versions' in answer ? answer.versions : null;
    if (!Array.isArray(versions)) throw new RosterNotFiled("The company's earlier rosters could not be read.");
    const served = versions.map(
      (m) => fromCompanyWire(m, { company: d.accountId, kind: 'roster', id: ROSTER_ID }).sealed
    );
    above = Math.max(above, ...served.map((r) => r.version));
    const older = served
      .filter(
        (r) =>
          r.version < held.roster.version &&
          heldAsFiled(held.here, r) &&
          (!held.refusedForItsFiler || !filerRefusedHere(held.here, verifiedCompanyFiler(r)!, r.version))
      )
      .sort((a, b) => b.version - a.version);
    if (held.refusedForItsFiler) {
      const base = older[0];
      if (base === undefined) {
        throw new RosterNotFiled(
          "No version of the company's roster filed by a seat that may file one can be read, so the version " +
            'every device refuses is not followed from here.'
        );
      }
      signers = activeIn(base).map((b) => boundFrom(b, seated, held.witnesses));
      unnamed = unnamedIn(signers, stayingIn(held.witnesses), held.waited);
    }
    for (const rec of older) {
      if (unnamed.length === 0) break;
      const theirs = activeIn(rec);
      for (const seat of unnamed) {
        const found = theirs.find((s) => (s.leafCommitment ?? '').toLowerCase() === seat);
        if (found !== undefined) signers.push(found);
      }
      unnamed = unnamedIn(signers, stayingIn(held.witnesses), held.waited);
    }
  }
  for (const seat of unnamed) {
    const own = seated.find((s) => (s.leafCommitment ?? '').toLowerCase() === seat);
    if (own !== undefined) signers.push(own);
  }
  unnamed = unnamedIn(signers, stayingIn(held.witnesses), held.waited);
  if (unnamed.length > 0) {
    throw new RosterNotFiled(
      `No version of the company's roster this device can read names an entry for ${unnamed.length} ` +
        "seat(s) the company's account holds on the chain, so a version filed from here would leave a signer out."
    );
  }
  return { signers: oneEntryPerSeat(signers, held.witnesses), above };
};

/**
 * The entries a roster filed from here goes in with: while nothing is anchored, the founding state and roster first, as
 * the first anchor must hold them. Read before the roster is filed, so a version filed is always entered.
 */
export const withTheFoundingFirst = async (
  d: Pick<RosterDoors, 'accountId' | 'signingSecret' | 'view'>,
  nothingAnchored: boolean,
  entry: ManifestEntryBody
): Promise<ManifestEntryBody[]> => {
  if (!nothingAnchored) return [entry];
  const mine = signingPublicKeyOf(d.signingSecret);
  const service = rosterServiceOf(d);
  const first = (kind: 'state' | 'roster', id: string): Promise<SealedCompanyRecord | null> => service.first(kind, id);
  let state: SealedCompanyRecord | null;
  let roster: SealedCompanyRecord | null;
  try {
    [state, roster] = await Promise.all([
      first('state', stateRecordId(FOUNDING_KEY_EPOCH)),
      first('roster', ROSTER_ID)
    ]);
  } catch {
    return [entry];
  }
  const founding = [
    state !== null && foundingStateRefusal(state, d.accountId, mine) === null ? state : null,
    roster !== null && foundingRosterRefusal(roster, d.accountId, mine) === null ? roster : null
  ].filter((r): r is SealedCompanyRecord => r !== null);
  return [...founding.map(companyRecordEntry), entry];
};
const rosterReadHere = async (d: RosterDoors, mayEnter: boolean): Promise<RosterHere> => {
  const service = rosterServiceOf(d);
  const sealed = servedOr(SERVED.account, await service.account(), (cause) => new AccountNotServed({ cause }));
  let read: RosterRead;
  try {
    read = await rosterBelievedHere(sealed, d.viewingKey, {
      ...d,
      own: { signingPublicKey: signingPublicKeyOf(d.signingSecret) },
      proposals: async () => servedProposalsOf(await service.proposals())
    });
  } catch (e) {
    if (!(e instanceof RosterNotBelieved)) throw e;
    /* This seat's own filing whose entry was lost is entered again, once, and the roster read again. */
    if (e.ownUnentered !== null && mayEnter) {
      await d.entered.enter(
        await withTheFoundingFirst(d, e.ownUnentered.nothingAnchored, companyRecordEntry(e.ownUnentered.roster))
      );
      return rosterReadHere(d, false);
    }
    /* Another seat's filing whose entry was lost is entered with the entry it carries, once, and the roster read again. */
    if (
      e.records !== null &&
      mayEnter &&
      sealed.roster != null &&
      (await carriedEntriesEntered({ accountId: d.accountId, manifest: service.manifest }, e.records, [sealed.roster]))
        .entered > 0
    )
      return rosterReadHere(d, false);
    if (e.followable === null) throw new RosterNotFiled(e.message);
    const held = e.followable;
    const { signers, above } = await carriedHere(d, held, true);
    const carried: Account = {
      ...held.opened,
      signers: [...signers, ...held.opened.signers.filter((s) => s.status !== 'active')]
    };
    const { believed, refused, attesting } = believedSigners(carried.signers, held.witnesses);
    return {
      sealed,
      opened: held.opened,
      version: above,
      refused,
      witnesses: held.witnesses,
      held,
      carried,
      account: {
        ...carried,
        signers: believed,
        attesting,
        notBelieved: seatsNotBelieved(believed, stayingIn(held.witnesses))
      },
      followed: { version: held.roster.version, why: e.message }
    };
  }
  const { signers, above } = await carriedHere(d, read.held, false);
  return {
    sealed,
    ...read,
    version: above,
    followed: null,
    carried: { ...read.opened, signers: [...signers, ...read.opened.signers.filter((s) => s.status !== 'active')] }
  };
};

/**
 * The company and its signers as this device believes them now, to change from here, following a newest version every
 * device refuses and entering again, once, a filing whose entry was lost; nothing is kept from an earlier read.
 * @throws {RosterNotBelieved} for any other refusal; nothing is filed.
 */
export async function rosterHere(d: RosterDoors): Promise<RosterHere> {
  return rosterReadHere(d, true);
}
