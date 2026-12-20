/** Who founded a company, as this device believes it from the company's first header and its account's deploy. */
import { FOUNDING_KEY_EPOCH, stateRecordId } from '../../../src/core/founding-state.js';
import { ROSTER_ID } from '../../../src/core/roster-record.js';
import { companyRecordEntry, recordKeyOf } from '../../../src/midnight/record-manifest.js';
import type { RecordsAsked } from '../../../src/midnight/records-held.js';
import type { SealedCompanyRecord } from '../../../src/midnight/sealed-record-wire.js';
import type { DirectorySeat } from '../../../src/midnight/seat-directory.js';
import type { AccountDeployed } from './governed-call-builder.js';
import { ANCHOR_REFUSAL, pastAStop } from './record-refused-here.js';
import type { DirectoryHere } from './vault-page-doors.js';

/** Said wherever a company's founding seat is asked for before anything of the company is anchored on chain. */
const NOT_FOUNDED_ON_CHAIN =
  "the company's founding records are not anchored on chain yet, so its founding seat cannot be " +
  'said. Its founding signer anchors them by opening the company on their own device';

/** What a read asks to say who founded the company: its first header, and its first state and roster. */
export const FOUNDING_ASKED: RecordsAsked = Object.freeze({ founding: true });

/**
 * Why the account was not held by the founding seat's own wallet alone from its deploy, or null: a deploy is signed by
 * nobody, so one seat, its key alone at threshold one, no update and no second creation step is what the chain can show.
 */
const heldFromTheStartRefusal = (deployed: AccountDeployed | null | undefined, seat: DirectorySeat): string | null => {
  const none =
    "the company's account was not held by its founding signer's own wallet alone from its deploy, so it has no founding " +
    "seat this device believes. Create the company again from its founding signer's device";
  if (deployed === undefined || deployed === null) return none;
  const key = deployed.committee[0];
  const own = seat.committeeKey;
  const heldByTheSeat =
    deployed.committee.length === 1 &&
    deployed.threshold === 1 &&
    key !== undefined &&
    own !== undefined &&
    key.tag.toLowerCase() === own.tag.toLowerCase() &&
    key.value.toLowerCase() === own.value.toLowerCase();
  const seatedAlone = deployed.seats.length === 1 && deployed.seats[0]!.toLowerCase() === seat.seat;
  return heldByTheSeat && seatedAlone && deployed.updates === 0 && !deployed.ranALaterStep ? null : none;
};

/**
 * The founding seat's entry as this device believes it, or why not: the one seat the company's first header names, which
 * signed it, holding the account alone from its deploy (`heldFromTheStartRefusal`). Asked of a `FOUNDING_ASKED` read.
 */
export const foundingSeatHere = (here: DirectoryHere): DirectorySeat | string => {
  const first = here.records.first;
  if (first === undefined) {
    if (here.records.stopped !== null && here.records.reached.seq < 0) return pastAStop(here.records.stopped);
    return 'this read did not ask who founded the company, so its founding seat is not said. Reload the page';
  }
  if (first === null) return here.records.stopped === null ? NOT_FOUNDED_ON_CHAIN : pastAStop(here.records.stopped);
  const seats = here.records.firstSeats;
  if (seats === undefined || seats === null) {
    return (
      "the seats the company's first anchor names do not make the signer root its anchor call checked, so its founding " +
      "seat cannot be said. Tell the company's other seats"
    );
  }
  if (seats.length !== 1) {
    return (
      `the company's first anchor was made with ${seats.length} seats on its account, so its founding records were not ` +
      'anchored before a second signer was seated and no seat can be said to have founded it. Create the company again'
    );
  }
  const seat = here.dir.seats.find((s) => s.seat === seats[0]!.toLowerCase());
  if (seat === undefined)
    return "the seat the company's first anchor names has no entry in its directory that this device believes";
  if (seat.signingKey !== first.anchoredBy.publicKey.toLowerCase()) {
    return (
      "the company's first anchor was not made by the one seat its account held then, so no seat can be said to have " +
      "founded it. Tell the company's other seats"
    );
  }
  return heldFromTheStartRefusal(here.records.deployed, seat) ?? seat;
};

/**
 * Why this device does not believe a record the company was founded with, or null: shaped as `shape` says under the
 * founding seat's signing key, and that very version entered by that seat in the company's first header.
 */
export const foundingRecordRefusalHere = (
  here: DirectoryHere,
  rec: SealedCompanyRecord,
  shape: (foundingSigningKey: string) => string | null
): string | null => {
  const seat = foundingSeatHere(here);
  if (typeof seat === 'string') return seat;
  const why = shape(seat.signingKey);
  if (why !== null) return why;
  const entry = companyRecordEntry(rec);
  const anchored = (here.records.history.get(recordKeyOf(entry)) ?? []).find((x) => x.version === entry.version);
  if (anchored === undefined || anchored.batch !== 0) {
    return "the company's first anchor does not hold it, so it is not a record the company was founded with";
  }
  if (anchored.digest !== entry.digest) return ANCHOR_REFUSAL['not-the-anchored-bytes'];
  if (anchored.filedBy !== seat.signingKey) return ANCHOR_REFUSAL['not-the-filers-entry'];
  return null;
};

/**
 * Whether the company is founded on chain, null when it is and why not when not: its founding seat said, and its first
 * header holding its first state and roster, each entered by that seat.
 */
export const foundedOnChainHere = (here: DirectoryHere): string | null => {
  const seat = foundingSeatHere(here);
  if (typeof seat === 'string') return seat;
  const held = (kind: 'state' | 'roster', id: string) =>
    (here.records.history.get(recordKeyOf({ store: 'company', kind, id })) ?? []).some(
      (x) => x.version === 1 && x.batch === 0 && x.filedBy === seat.signingKey
    );
  if (!held('state', stateRecordId(FOUNDING_KEY_EPOCH)) || !held('roster', ROSTER_ID)) {
    return "the company's first anchor does not hold its first state and its first roster, entered by its founding seat";
  }
  return null;
};
