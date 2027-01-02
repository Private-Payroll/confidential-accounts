/**
 * What the vault screen hands the vault operations, from this page's own session: the seat directory this device
 * believes, the company's records over the mounted records route, and the roster this device opened.
 */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { type ProposalIdentityOf } from 'vaults-core/core/invitation.js';
import type { LeafOf, SeatOpening } from 'vaults-core/core/seat-opening.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import type { OwnCopyOpener } from 'vaults-core/midnight/on-chain-seal.js';
import { directoryEntry, type RecordRead } from 'vaults-core/midnight/record-manifest.js';
import { type CheckedHead } from 'vaults-core/midnight/record-tree.js';
import {
  askedFor,
  DIRECTORY,
  heldStandingOf,
  namedIn,
  neverEnteredIn,
  type RecordsAsked,
  type RecordsHeld
} from 'vaults-core/midnight/records-held.js';
import { type SealedCompanyRecord, type WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import {
  type AccountHeld,
  type Directory,
  type DirectoryFiling,
  type DirectorySeat,
  type FiledKind,
  FILING_REFUSAL,
  notOnTheChainNow,
  type RetiredOnChain
} from 'vaults-core/midnight/seat-directory.js';
import type { PoolSigner } from 'vaults-core/midnight/vault-pool.js';

import type { DeviceRecords, DeviceSigner } from './deposit-on-device.js';
import { believedIn, memberHere, replaysOf } from './directory-replayed-here.js';
import { type DirectoryReplaysKept } from './directory-replays-kept.js';
import type { AccountDeployed } from './governed-call-builder.js';
import type { BatchLanded } from './held-heads-here.js';
import { removedWithRetirementOwed } from './key-change-owed.js';
import { type HeldForReading } from './keys-by-purpose.js';
import { mayEnterItsOwnHere, unenteredSaidIn } from './own-filing-unentered.js';
import {
  anchorRefusal,
  type FilingRefusal,
  type ListedOf,
  type ListedStore,
  olderKeyRefusal,
  otherBytesRefusal,
  PAST_ITS_BOUNDARY,
  pastAStop,
  pastItsBoundaryHere,
  refusalHere,
  stoppedRefusal,
  withheldRefusal
} from './record-refused-here.js';
import { type RecordsKeyAttested } from './records-keys-attested.js';
import { SealedPoolRead } from './sealed-pool-read.js';
import type { FilingJudge, FreshJudge, ReadsThroughTheView } from './sealed-store-reach.js';
import { RecordWithheld } from './sealed-store-refusals.js';
import { type InvitedSeatsRead } from './seat-not-read-on-the-chain.js';
import { type StartedFrom } from './tree-kept-here.js';

export { attestedIn, leaversStatementIn } from './records-keys-attested.js';

/**
 * This device as a signer of the company's vaults: its seat, and the records key worked out from the company key its
 * wallet released, never from a key the roster names.
 */
export const deviceSignerFrom = (seat: string, companyKey: Hex, ownCopy?: OwnCopyOpener): DeviceSigner => {
  const key = fromHex(companyKey);
  return {
    signerId: seat.toLowerCase(),
    wrappingSecret: recordsKeypairFrom(key).secret,
    companyKey: key,
    ...(ownCopy === undefined ? {} : { ownCopy })
  };
};

/**
 * Why this device does not believe a seat now, or null. Its own wallet must have attested its records key, and it must
 * be held and not retired. This one rule decides who vault records and secrets go to, and whose wallet invited.
 */
export const seatNotBelievedHere = (here: DirectoryHere, seat: DirectorySeat): string | null => {
  if (here.another.has(seat.seat)) return 'its own wallet has not attested the records key its directory entry names';
  if (seat.retired !== null) return 'it has retired';
  const off = notOnTheChainNow(seat, here.holders);
  return off === null ? null : FILING_REFUSAL[off].replace(/^it is signed by a seat /u, 'it is a seat ');
};

/**
 * Who a vault's pool and journals are sealed to, read afresh for each write: every seat this device believes now, to
 * the records key its directory entry names. A seat with no entry yet is added at the first write after it has one.
 */
export const readersIn = (directory: DirectoryRead) => ({
  signers: async (): Promise<readonly PoolSigner[]> => {
    const here = await directory();
    return here.dir.seats
      .filter((x) => seatNotBelievedHere(here, x) === null)
      .map((x) => ({ id: x.seat, wrappingPublicKey: x.wrappingKey }));
  }
});

/** What this device reads to believe a company's directory: every filing, its own wallet's read of the chain, and the roster's statements. */
export interface DirectoryHereDeps {
  readonly filings: () => Promise<readonly DirectoryFiling[]>;
  readonly label: CompanyLabel;
  readonly accountId: string;
  /**
   * The company's keys as this device holds them, or a reader's purpose keys; each entry's proof is tried with every key
   * held (`keysInTheFilings`), a bare key being the one key of a company never changed.
   */
  readonly viewingKey: HeldForReading;
  /** Who holds the account now and its approval threshold, as the person's own wallet read it for this read. */
  readonly holders: () => Promise<AccountHoldersRead>;
  /** The records-key statements in the roster this device opened. */
  readonly attested: () => Promise<readonly RecordsKeyAttested[]>;
  /**
   * The leaf the account's own `signerLeaf` makes of each opening, in this device's vault worker, in the order asked, null
   * where it could not: what every entry's opening is checked against before the replay, never the service's word.
   */
  readonly leaves: (openings: readonly SeatOpening[]) => Promise<readonly (string | null)[]>;
  /**
   * The digest the company's account recorded for each seat's retirement as it carried that seat's removal, null where
   * it holds none, as the person's own wallet reads the account: what a retirement in the directory is believed from.
   */
  readonly retiredOnChain: (seats: readonly string[]) => Promise<ReadonlyMap<string, string | null>>;
  /**
   * The seat each invitation made by address took, read in this device's vault worker from the account's history
   * (`seatsInvitedIn`), null where no seating call closed it; absent, the read stops (`seatsTakenAsked`).
   */
  readonly invitedSeats?: InvitedSeatsRead;
  /**
   * A proposal's identity on chain from its change and salt, worked out in this device's vault worker: what an invitation
   * made by address must make (`invitationMakesItsProposal`); absent, no seat is believed from such an invitation.
   */
  readonly proposalIdentity?: ProposalIdentityOf;
  /**
   * The company's records for what this read asked, read with the directory just believed (`recordsHeldHere`): headers
   * checked up to the head at the wallet's indexer, the leaves asked proven against it, who held each version (`held`).
   */
  readonly anchored: (directory: DirectoryBelieved, asked: RecordsAsked) => Promise<RecordsHeldHere>;
  /**
   * Where this read finds and keeps replays of the directory, in memory only (`directoryReplaysInMemory`); absent, the
   * page's own.
   */
  readonly kept?: DirectoryReplaysKept;
}

/**
 * Who held the account when each directory version was anchored, which a filing of that version is judged against.
 * Undefined while it is not anchored; null when this device could not check a header before it.
 */
export type HeldAsAnchored = (version: number) => AccountHeld | null | undefined;

/**
 * The seats the company's first header names, every leaf but the vacant one, when they make the signer root its anchor
 * call checked; null when they do not; absent while nothing is anchored or founding was not asked (`foundingSeatHere`).
 */
interface FirstAnchorSeats {
  readonly firstSeats?: readonly string[] | null;
  /** How the account was deployed, as its history at the indexer the person's own wallet names shows it; null when it does not open with its deploy. */
  readonly deployed?: AccountDeployed | null;
}

/**
 * The company's records as one read holds them, with who held the account as each directory version was anchored and,
 * where a header could not be checked for want of the directory, the first version left out or served as other bytes.
 */
export type RecordsHeldHere = RecordsHeld & {
  readonly held?: HeldAsAnchored;
  /**
   * The newest version of each record asked that the service gave as not yet anchored, by `recordKeyOf`, whether this
   * read believed that entry or left it out: what the company's manifest held of it when this read was made.
   */
  readonly seenWaiting?: ReadonlyMap<string, number>;
  readonly directoryServed?: { readonly version: number; readonly without: boolean };
  /**
   * Where this device began checking the company's records when not from its first batch: the head a payroll run's
   * approvers vouched for, or the header before the latest for a company one key holds.
   */
  readonly checkedFrom?: StartedFrom;
  /**
   * Where a recovery the read went through resumed from, and the last batch
   * this device had checked that the quorum gave up (`recoveredSaid`).
   */
  readonly recovered?: { readonly resumedFrom: CheckedHead; readonly gaveUpTo: number };
  /**
   * The filing keys of the seats an approved removal is about (`AnchorDoors.leaving`) and of every retired seat, each with
   * its boundary at its removal's raise; no version such a seat files past it is anchored or believed.
   */
  readonly leaving?: LeavingBoundaries;
  /** The filing keys of leaving or retired seats whose removal's raise head this device could not reach: none of theirs is believed. */
  readonly leftUnchecked?: ReadonlySet<string>;
  /**
   * The batch whose anchor left a landed `head` (-1 for the empty head), walking this device's check back to it when it
   * started later; null when no header the service gives makes it. A removal's boundary is judged there.
   */
  readonly seqAtHead?: (head: string) => Promise<number | null>;
  /** When a batch's anchor landed and whether a recovery came since (`headsHere`); null for one not shown to have landed. */
  readonly landedOf?: (batch: number) => Promise<BatchLanded | null>;
  /** The time of the block a recovery last moved the records in, or null while none has. */
  readonly lastRecovery?: number | null;
  /** The time of the block a signer was last removed in, null while none was; absent where that was not read. */
  readonly lastRemoval?: number | null;
} & FirstAnchorSeats;

/**
 * Leaving seats by filing key, each with the last version of each record it filed that the anchored head at its
 * removal's raise holds (`leavingBoundariesHere`, `retiredBoundariesIn`).
 */
export type LeavingBoundaries = ReadonlyMap<string, Readonly<Record<string, number>>>;

/** The directory, and the company's records for what a read asks, read afresh (`directoryHere`): every reader's door. */
export type DirectoryRead = (asked?: RecordsAsked) => Promise<DirectoryHere>;

/** A company's directory as this device believes it, before the company's records are read with it. */
export type DirectoryBelieved = Omit<DirectoryHere, 'records'>;

/**
 * A company's directory as this device believes it for one read, with the chain read it was believed against and the
 * company's records as the head on chain holds them for what the read asked.
 */
export interface DirectoryHere {
  /** The company's records as the head on chain holds them for this read: what every record read here is believed by. */
  readonly records: RecordsHeld &
    FirstAnchorSeats &
    Pick<
      RecordsHeldHere,
      'checkedFrom' | 'leaving' | 'leftUnchecked' | 'seqAtHead' | 'landedOf' | 'lastRecovery' | 'lastRemoval' | 'held'
    >;
  readonly dir: Directory;
  readonly holders: AccountHoldersRead;
  /** The leaf the account's own `signerLeaf` makes of each entry's opening for this read, null for one not asked. */
  readonly leafOf: LeafOf;
  /** What the account recorded for each seat a retirement names and each seat claimed that it no longer holds. */
  readonly retiredOnChain: RetiredOnChain;
  /** The seats whose entry names a wrapping key their own wallet did not attest. */
  readonly another: ReadonlySet<string>;
  /**
   * The directory as it stood at `version`, replayed by the same rules as `dir` with each filing's digest, each anchored
   * version counted against who held the account then (`held`); null past the filings given.
   */
  readonly at: (
    version: number,
    held?: HeldAsAnchored
  ) => { readonly dir: Directory; readonly digests: readonly Hex[] } | null;
  /**
   * The directory versions the company's records passed over, as served: filed, never entered, a later version anchored
   * past each. None is applied; each is said with its way out (`passedOverSaid`).
   */
  readonly passedOver?: readonly DirectoryFiling[];
  /** The directory versions this read's replay refused: filed, and never applied, so nothing waits for their anchor. */
  readonly refusedAt?: ReadonlySet<number>;
}

/**
 * The directory served is at least the one anchored, byte for byte: served older, or with other bytes at a version,
 * it would have a seat believed or not on a directory nobody filed.
 */
function servedAtLeastAnchored(
  filings: readonly DirectoryFiling[],
  records: Pick<RecordsHeldHere, 'directory'>,
  directoryServed: RecordsHeldHere['directoryServed']
): void {
  const found = [...records.directory].find(
    ([v, d]) => filings[v - 1] === undefined || directoryEntry(filings[v - 1]!).digest !== d.digest
  );
  const back =
    found === undefined ? directoryServed : { version: found[0], without: filings[found[0] - 1] === undefined };
  if (back !== undefined) {
    throw new Error(
      `the company's directory was served ${back.without ? 'without' : 'with other bytes at'} ` +
        `version ${back.version}, which the company's records anchor on chain, so no seat in it is believed. Reload the page; if it ` +
        "happens again, the service is withholding the company's directory"
    );
  }
}

/**
 * The directory as replayed with its records, whether or not their check stopped, for the anchor door that must say why
 * (`anchorTheRecordsHere`). A replay is kept, and gone on from, only for the same filings judged the same way.
 */
export const directoryWithItsRecordsHere = async (
  deps: DirectoryHereDeps,
  asked: RecordsAsked = {}
): Promise<DirectoryHere> => {
  const [filings, holders, attested] = await Promise.all([deps.filings(), deps.holders(), deps.attested()]);
  const founding = typeof holders.founding === 'string' ? holders.founding : null;
  const member = await memberHere(deps, filings, founding, holders.seats);
  const replays = replaysOf(deps, filings, holders, founding, member);
  const believedAs = believedIn(deps, filings, holders, attested, member, replays);
  const asServed = replays.replayOf(filings.length, undefined, filings.length);
  const { held, directoryServed, ...records } = await deps.anchored(believedAs(asServed.replayed.dir), asked);
  /*
   * Every version the anchor holds counted against who held the account as it was anchored, never who holds it now:
   * one replay, kept up to the newest version the anchor holds.
   */
  const newestAnchored = Math.max(0, ...records.directory.keys());
  const asHeld = replays.replayOf(filings.length, held, newestAnchored);
  const replayed = asHeld.replayed;
  const believed = believedAs(replayed.dir, held);
  servedAtLeastAnchored(filings, records, directoryServed);
  asServed.keep();
  asHeld.keep();
  const passedOver = neverEnteredIn(records, DIRECTORY).flatMap((v) =>
    filings[v - 1] === undefined ? [] : [filings[v - 1]!]
  );
  return {
    ...believed,
    records: { ...records, held },
    passedOver,
    refusedAt: new Set(replayed.refused.keys())
  };
};

/**
 * The directory this device believes, read afresh with the company's records for what this read asked. Throws when
 * anything it reads cannot be read, and while the records cannot be read past a header this device could not check.
 */
export const directoryHere = async (deps: DirectoryHereDeps, asked: RecordsAsked = {}): Promise<DirectoryHere> => {
  const here = await directoryWithItsRecordsHere(deps, asked);
  /*
   * Who held the account as a version past an unchecked header was anchored cannot be said, so who may act, who is
   * wrapped to and the roster are refused there, as every record read past it is.
   */
  if (here.records.stopped !== null) throw new Error(pastAStop(here.records.stopped));
  return here;
};

/**
 * What a directory version passed over means and the way past it, or null when none was: a seat's own entry is filed
 * again at its next action, and a retirement when a signer who stays finishes the removal again.
 */
export const passedOverSaid = (here: Pick<DirectoryHere, 'passedOver'>): string | null => {
  const over = here.passedOver ?? [];
  if (over.length === 0) return null;
  const versionsOf = (kind: string) => over.filter((f) => f.change.kind === kind).map((f) => f.version);
  const claims = versionsOf('claim');
  const retirements = versionsOf('retire');
  return (
    `the company's records passed over version${over.length > 1 ? 's' : ''} ` +
    `${over.map((f) => f.version).join(', ')} of its directory - never entered while a later version was anchored - so their changes are not applied` +
    (claims.length > 0
      ? `; the seat whose entry version ${claims.join(', ')} holds files it again in its next action in its wallet`
      : '') +
    (retirements.length > 0
      ? `; the retirement version ${retirements.join(', ')} holds is filed again when a signer who stays finishes that removal again in their wallet`
      : '')
  );
};

/**
 * Why a version read as the newest is not known to be the newest the company's records name, or null: a newer version
 * entered, anchored or not, or a header this device could not check, which may hold one.
 */
export const newerNamedRefusal = (here: DirectoryHere, read: RecordRead): FilingRefusal | null => {
  if (here.records.stopped !== null) return stoppedRefusal(here.records.stopped);
  const s = heldStandingOf(here.records, read);
  if (s.standing === 'not-asked') return anchorRefusal('not-asked');
  return s.newest > (read.version ?? 0) ? anchorRefusal('newer-withheld') : null;
};

/**
 * The directory versions not yet anchored: every one above the newest the anchor holds that the replay did not refuse,
 * so a service filing refused versions holds nothing back. What a threshold rise and a seat action's anchor wait for.
 */
export const directoryNotYetAnchored = (
  here: Pick<DirectoryHere, 'dir' | 'records' | 'refusedAt'>
): readonly number[] => {
  const newest = Math.max(0, ...here.records.directory.keys());
  return Array.from({ length: Math.max(0, here.dir.version - newest) }, (_, i) => newest + i + 1).filter(
    (v) => here.refusedAt?.has(v) !== true
  );
};

/** The seats a record sealed to each reader is wrapped to, by seat, in lower case. */
export const readersOf = (rec: SealedCompanyRecord): Set<string> =>
  new Set(rec.wrapped.map((w) => String(w.signerId).toLowerCase()));

/**
 * Whether a record is sealed to a seat retired before the batch that anchored it, or retired now when not yet anchored,
 * so a version anchored with its seat's retirement stays readable; a directory this read cannot replay counts as retired.
 */
export const sealedToARetiredSeat = (
  here: DirectoryHere,
  held: { readonly batch: number; readonly dirVersion: number } | null,
  rec: SealedCompanyRecord
): boolean => {
  let dir: Directory | null = here.dir;
  if (held !== null) {
    let before = 0;
    for (let v = 1; v <= held.dirVersion; v += 1) {
      const d = here.records.directory.get(v);
      if (d === undefined) return true;
      if (d.batch < held.batch) before = v;
    }
    /* Nothing anchored before its batch: no seat had been retired yet. */
    if (before === 0) return false;
    dir = here.at(before)?.dir ?? null;
  }
  if (dir === null) return true;
  const readers = readersOf(rec);
  return dir.seats.some((x) => x.retired !== null && readers.has(x.seat.toLowerCase()));
};

/** Who this device believes filed a version, and whether it is what the head on chain holds, for one read; and what was withheld. */
export const judgeIn = (here: DirectoryHere): FilingJudge & Required<Pick<FilingJudge, 'refusal'>> => {
  const refusal: NonNullable<FilingJudge['refusal']> = (filer, kind, recordKey, read, newest = false, sealedAt) =>
    refusalHere(here, filer, kind, recordKey, read, newest, sealedAt);
  return Object.assign((...of: Parameters<typeof refusal>) => refusal(...of)?.says ?? null, {
    refusal,
    pastItsBoundary: (filer: Hex | null, recordKey: string, version: number) =>
      filer !== null && pastItsBoundaryHere(here, filer, recordKey, version)?.code === PAST_ITS_BOUNDARY,
    withheld: (read: Pick<RecordRead, 'store' | 'kind' | 'id'>) => withheldRefusal(here, read),
    neverEntered: (read: Pick<RecordRead, 'store' | 'kind' | 'id'> & { readonly version: number }) =>
      askedFor(here.records, read) && neverEnteredIn(here.records, read).includes(read.version),
    ownUnentered: (own: Hex, filer: Hex | null, kind: FiledKind, recordKey: string, read: RecordRead) =>
      mayEnterItsOwnHere(here, own, filer, kind, recordKey, read),
    /* A seat this device's reading does not show yet has no retirement on the chain, so it is never taken for a gone one. */
    offTheAccount: (seats: readonly string[]) => seats.filter((s) => removedWithRetirementOwed(here, s.toLowerCase())),
    /* A version entered after the held read, or a newer one named and not given, may read otherwise over a fresh one. */
    heldBehind: ({ code }: FilingRefusal) => code === 'not-entered' || code === 'newer-withheld'
  });
};

/**
 * The company's runs or proposals as this device believes them, with `leftOut`: each sealed under an older key than the
 * one in force at its entry, by id with why, so it costs only itself; `setAside` holds those as served.
 */
export type Listed<T> = readonly T[] & {
  readonly leftOut: ReadonlyMap<string, string>;
  readonly setAside: readonly T[];
};

/** `records` with the records left out of it beside them; a list kept or mapped from one keeps them with this. */
export const withLeftOut = <T>(
  records: readonly T[],
  leftOut: ReadonlyMap<string, string>,
  setAside: readonly T[] = []
): Listed<T> => Object.assign([...records], { leftOut, setAside });

/** Every record of one store and kind the company's records name, anchored or not yet, by id; the kind must be asked. */
export const namedHere = (here: DirectoryHere, store: RecordRead['store'], kind: string): readonly string[] =>
  namedIn(here.records, { store, kind });

/**
 * A list the service served, refused (`RecordWithheld`) when it leaves out a record the company's records name or serves
 * one as other bytes; one sealed under an older key is left out by name (`leftOut`). Needs the kind asked whole.
 */
export const listedHere = <S extends ListedStore, T extends ListedOf[S]>(
  here: DirectoryHere,
  store: S,
  listed: readonly T[],
  what: string
): Listed<T> => {
  const given = new Set(listed.map((x) => x.id));
  const named = namedHere(here, store, store);
  const missing = named.filter((id) => !given.has(id));
  if (missing.length > 0) {
    const id = missing[0]!;
    const why =
      withheldRefusal(here, { store, kind: store, id }) ??
      "the company's records name it and the service did not give it. Reload the page; if it happens again, the service is withholding it";
    throw new RecordWithheld(`${what} (${id}${missing.length > 1 ? `, and ${missing.length - 1} more` : ''})`, why);
  }
  const names = new Set(named);
  const leftOut = new Map<string, string>();
  for (const x of listed) {
    if (!names.has(x.id)) continue;
    const why = otherBytesRefusal(here, store, x);
    if (why !== null)
      throw new RecordWithheld(
        `${what} (${x.id})`,
        `the service gave it as other bytes than the company's records name: ${why}`
      );
    const older = olderKeyRefusal(here, store, x);
    if (older !== null) leftOut.set(x.id, older);
  }
  return withLeftOut(
    listed.filter((x) => !leftOut.has(x.id)),
    leftOut,
    listed.filter((x) => leftOut.has(x.id))
  );
};

/** A record looked for by id and left out of its list for the key it was sealed under, refused by name. */
export class RecordSealedUnderAnOlderKey extends Error {
  constructor(
    readonly record: string,
    readonly why: string
  ) {
    super(`this ${record} is not believed, because ${why}. Nothing is built on it.`);
    this.name = 'RecordSealedUnderAnOlderKey';
  }
}

/**
 * Throws `RecordSealedUnderAnOlderKey` when the record `id` was left out of `listed` for the key it was sealed under,
 * so a reader looking for it says that, not that the company holds no such record.
 */
export const refusedForItsKey = (
  listed: { readonly leftOut?: ReadonlyMap<string, string> },
  id: string,
  what: string
): undefined => {
  const why = listed.leftOut?.get(id);
  if (why !== undefined) throw new RecordSealedUnderAnOlderKey(`${what} (${id})`, why);
  return undefined;
};

/** What a read asks to have one store's records of one kind listed: the kind whole. */
export const kindAsked = (store: RecordRead['store'], kind: string = store): RecordsAsked => ({
  kinds: [{ store, kind }]
});

/**
 * Who this device believes filed a version, worked out afresh by `directoryHere` for every read, for the records and kinds
 * that read names; a seat with no attested statement is refused, never skipped, and so is a record the read did not name.
 */
export const directoryJudge =
  (deps: DirectoryHereDeps): FreshJudge =>
  async (asked) => {
    let here: DirectoryHere;
    try {
      here = await directoryHere(deps, asked);
    } catch (e) {
      const why = `who filed it could not be checked (${messageOf(e)})`;
      /* Nothing is believed, and nothing the service leaves out is read as absent: a record not given is refused the same way. */
      return Object.assign(() => why, { withheld: () => why });
    }
    return Object.assign(judgeIn(here), { unenteredSaid: unenteredSaidIn(here, deps.attested) });
  };

/**
 * The vault's records as a read reaches them: stores that hold no key, so filing is refused before anything is sent
 * (`ReadFilesNothing`). The stores that file are `deviceRecordsFor`'s (vault-records-filed-here.ts).
 */
export const recordsReadHere =
  (judge: FreshJudge, joined: ReadsThroughTheView): DeviceRecords =>
  (record: WireRecord) =>
    new SealedPoolRead(record, joined, judge);
