/** The retirement of a leaving signer's seat: its terms, why a removal is refused here, and its filing once carried. */
import type { RetirementTerms } from '../../../src/core/proposal-filing.js';
import type { RecordsAsked } from '../../../src/midnight/records-held.js';
import { retirementOf } from '../../../src/midnight/retirement-digest.js';
import { COMPANY_RECORD_KINDS, WIRE_RECORDS } from '../../../src/midnight/sealed-record-wire.js';
import type { DirectorySeat } from '../../../src/midnight/seat-directory.js';
import type { RoundOnChain } from './governed-call-builder.js';
import { removedWithRetirementOwed } from './key-change-owed.js';
import type { RemovalDoors } from './signer-removed-on-device.js';
import type { DirectoryHere } from './vault-page-doors.js';

/** Every record a seat may have filed, asked of the company's records, with every entry not yet anchored. */
export const EVERY_RECORD_ASKED: RecordsAsked = Object.freeze({
  kinds: [
    ...COMPANY_RECORD_KINDS.map((kind) => ({ store: 'company' as const, kind })),
    ...WIRE_RECORDS.map((kind) => ({ store: 'vault' as const, kind })),
    { store: 'run' as const, kind: 'run' },
    { store: 'proposal' as const, kind: 'proposal' }
  ],
  everyPending: true
});

/** How many versions `filer` entered that the anchor does not hold yet, as this read sees them. */
export const leaversPendingIn = (here: DirectoryHere, filer: string): number =>
  here.records.notYetAnchored.filter(
    (e) => e.store !== 'directory' && e.filedBy.publicKey.toLowerCase() === filer.toLowerCase()
  ).length;

const sameStatement = (a: RetirementTerms['statement'], b: RetirementTerms['statement']): boolean =>
  a === undefined
    ? b === undefined
    : b !== undefined &&
      a.recordsKey.toLowerCase() === b.recordsKey.toLowerCase() &&
      a.seat.toLowerCase() === b.seat.toLowerCase() &&
      a.signature.toLowerCase() === b.signature.toLowerCase();

/** The retirement terms this device would raise for `seat` now: its statement where one counts, and the seat bar. */
export const retirementTermsHere = async (
  doors: RemovalDoors,
  here: DirectoryHere,
  seat: DirectorySeat
): Promise<RetirementTerms> => {
  const statement = await doors.leaversStatement(seat);
  return {
    threshold: here.holders.seatBar,
    ...(statement === null
      ? {}
      : { statement: { recordsKey: statement.recordsKey, seat: statement.seat, signature: statement.signature } })
  };
};

/** The proposal a removal's raise made, as the account's history at the wallet's indexer holds it; `no-history` where this page reads none. */
export type RaiseRead = RoundOnChain | 'no-history' | undefined;

/** The seat bar at the end of the block that raised a removal; otherwise why not, in words that say what resolves it. */
const seatBarAtRaise = (raise: RaiseRead): number | string => {
  if (raise === 'no-history') {
    return (
      "this page cannot read the account's history at the indexer your wallet names, so the approvals a change of who is " +
      'seated needed when the removal was raised cannot be judged. Reload the page to get the current version, then try again'
    );
  }
  if (raise?.atRaise === undefined) {
    return (
      'its raise was not read from the indexer your wallet names, so the approvals a change of who is seated needed when ' +
      'it was raised cannot be judged. Read the chain again in a moment, then try again'
    );
  }
  return raise.atRaise.seatBar;
};

/**
 * Why this device will not raise, approve or carry out this removal, or null, read from the records and the chain as
 * the person's own wallet reads them, never from the service; once raised, judged at the end of its raise's block.
 */
export const removalRefusalHere = async (
  doors: RemovalDoors,
  here: DirectoryHere,
  leaf: string,
  terms: RetirementTerms | undefined,
  raised = false,
  raise?: RaiseRead
): Promise<string | null> => {
  const inFlight = here.dir.seats.find(
    (x) => x.seat !== leaf && x.retired === null && removedWithRetirementOwed(here, x.seat)
  );
  if (inFlight !== undefined) {
    return (
      "another signer's removal is not finished: the chain no longer holds their seat and the company's directory does " +
      'not hold its retirement yet. Finish that removal first, which files its retirement, then this one'
    );
  }
  const seat = here.dir.seats.find((x) => x.seat === leaf);
  if (seat === undefined) {
    return terms === undefined
      ? null
      : "this removal carries a retirement for a seat the company's directory holds no entry for";
  }
  if (seat.retired !== null) return null;
  if (terms === undefined)
    return "this removal carries no retirement for a seat the company's directory holds an entry for";
  const atRaise = raised ? seatBarAtRaise(raise) : null;
  if (typeof atRaise === 'string') return atRaise;
  if (atRaise === null && terms.threshold < here.holders.seatBar) {
    return `its retirement is signed at ${terms.threshold} approvals, below the ${here.holders.seatBar} a change of who is seated needs now`;
  }
  if (atRaise !== null && terms.threshold < atRaise) {
    return (
      `its retirement is signed at ${terms.threshold} approvals, below the ${atRaise} a change of who is ` +
      "seated needed on the company's account when it was raised"
    );
  }
  const statement = await doors.leaversStatement(seat);
  return statement !== null && !sameStatement(terms.statement, statement)
    ? "its retirement leaves out, or changes, the records-key statement the leaving signer's own wallet signed, so " +
        'what they filed could not be read once they leave'
    : null;
};

/**
 * Files the retirement of `leaf` with `terms` as the directory's next version, once the chain has carried its removal;
 * true when the directory then believes it, which it does only as the chain recorded it.
 * @param terms undefined where the chain recorded no retirement, so the filing keeps nothing the seat filed
 */
export const retirementFiledHere = async (
  doors: RemovalDoors,
  leaf: string,
  terms: RetirementTerms | undefined
): Promise<boolean> => {
  if (doors.directoryChange === undefined) {
    throw new Error(
      "This page cannot file a retirement in the company's directory, so it finishes no removal. Reload the page to get " +
        'the current version. Anything this press already sent may have gone through and stands; nothing more is sent.'
    );
  }
  const here = await doors.records!.directory(EVERY_RECORD_ASKED);
  const kept = terms ?? { threshold: here.holders.seatBar };
  await doors.directoryChange(retirementOf(leaf, kept), here.dir.version + 1);
  const after = await doors.records!.directory();
  return after.dir.seats.some((x) => x.seat === leaf && x.retired !== null);
};
