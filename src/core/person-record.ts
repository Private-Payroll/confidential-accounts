/** A person on a company's payroll as one signed company record, and the payable and change rules over people; the server and the page both import it. */
import { readAddressClaim, typedAddressIsShielded } from 'midnight-identity/profile/address-claim';
import { joinCodeSignedBy } from 'midnight-identity/profile/join-code';

import { canonicalPeriod, isCalendarDate, isUtcMoment } from './calendar-days.js';
import { canonical, type Hex } from './crypto.js';
import type { EmployeeClassification } from './invitation.js';
import {
  datesOfTheRecordRefusal,
  outsideTheirDates,
  type PayableDates,
  payLinesOf,
  stopDateRefusal,
  STOPS
} from './payable-days.js';
import { payeeKeysRefusal } from './payee-keys.js';
import { openRecord, type RecordsKey, sealRecord } from './sealed-records.js';
export {
  classificationOn,
  datesOfTheRecordRefusal,
  daysOfPeriod,
  outsideTheirDates,
  type PayableDates,
  type PayableDays,
  payableDaysIn,
  payableDaysOrWhy,
  payLineFor,
  payLineOn,
  payLinesOf,
  periodsPastDraft,
  stopDateRefusal
} from './payable-days.js';
import {
  fromCompanyWire,
  type PersonFacts,
  PURPOSE_OF_KIND,
  type SealedCompanyRecord,
  SealedRecordWireRefused
} from '../midnight/sealed-record-wire.js';
import type { ClassificationLine, RosterEmployee, SealedEmployee } from './types.js';

/** Everything about a person that is sealed: the whole entry but its id, its company and where they stand, the one plain fact. */
type PersonSecrets = Omit<RosterEmployee, 'id' | 'accountId' | 'status'>;

/** The purpose key a person record is sealed under: the company's people key, apart from its runs' payroll key. */
const PERSON_PURPOSE = PURPOSE_OF_KIND.person;

/** A person sealed on this device as the next version of their record, everything private (their payslip key among it) under the people key; the filer's seat signs it when filed. */
export const sealPerson = (
  person: RosterEmployee,
  version: number,
  keyEpoch: number,
  viewingKey: RecordsKey
): SealedCompanyRecord => {
  const { id, accountId, status, ...secrets } = person;
  const facts: PersonFacts = { status };
  return {
    company: accountId,
    kind: 'person',
    id,
    version,
    keyEpoch,
    sealed: sealRecord(PERSON_PURPOSE, accountId, secrets satisfies PersonSecrets, viewingKey),
    wrapped: [],
    facts
  };
};

/** The employee row a person record is opened through, with the drop box waiting on their invitation. */
const employeeRowOf = (rec: SealedCompanyRecord, inbox: SealedEmployee['inbox']): SealedEmployee => {
  if (rec.kind !== 'person' || rec.facts === undefined)
    throw new Error(`a ${rec.kind} record is not a person, so it is not read as one.`);
  return {
    id: rec.id,
    accountId: rec.company,
    inbox,
    status: rec.facts.status,
    keyEpoch: rec.keyEpoch,
    sealed: rec.sealed
  };
};

// The address comes out as it was sealed; the payroll code decodes it again before anything is paid to it.
const openEmployeeRow = (r: SealedEmployee, viewingKey: RecordsKey): RosterEmployee => {
  const secrets = openRecord<PersonSecrets>(PERSON_PURPOSE, r.accountId, r.sealed, viewingKey);
  return {
    ...secrets,
    id: r.id,
    accountId: r.accountId,
    status: r.status,
    wrappingPublicKey: secrets.wrappingPublicKey ?? null
  };
};

/**
 * A person record, opened with the people key its reader holds.
 * @throws when it is not named as an employee or carries a vendor's payment terms, so the two lists never share an id or a rule.
 */
export const openPerson = (rec: SealedCompanyRecord, viewingKey: RecordsKey): RosterEmployee => {
  const person = openEmployeeRow(employeeRowOf(rec, null), viewingKey);
  if (!person.id.startsWith('emp_'))
    throw new Error(`${person.name}'s record is not an employee's, so it is not read as one.`);
  if ('terms' in person)
    throw new Error(
      `${person.name}'s record carries a vendor's payment terms, so it is not read as an employee: a vendor is a vendor entry.`
    );
  return person;
};

/** One person as the people read answers: their newest record, and whether a payee's hand-over waits on their invitation. */
export interface PersonOnTheWire {
  readonly rec: SealedCompanyRecord;
  readonly handedOver: boolean;
}

/** The people read's answer: every person whose newest record reads as a person record, and every person refused alone, with why. */
export interface PeopleServed {
  readonly people: PersonOnTheWire[];
  readonly refused: readonly { readonly id: string; readonly why: string }[];
}

/**
 * The people read's answer off the wire, each record checked to be a person record of `company`, a person that does not read as one refused alone with why; nothing is opened or believed here.
 * @throws when the answer is not a list or names nobody for one of its entries.
 */
export const peopleServed = (answer: unknown, company: string): PeopleServed => {
  const served = typeof answer === 'object' && answer !== null && 'people' in answer ? answer.people : undefined;
  if (!Array.isArray(served))
    throw new Error(
      "the service did not send the company's people, so none were read. That is not a payroll with nobody on it."
    );
  const people: PersonOnTheWire[] = [];
  const refused: { id: string; why: string }[] = [];
  const rows: readonly unknown[] = served;
  for (const row of rows) {
    const filed = typeof row === 'object' && row !== null && 'filed' in row ? row.filed : undefined;
    const id = typeof filed === 'object' && filed !== null && 'id' in filed ? filed.id : undefined;
    if (typeof id !== 'string')
      throw new Error('one of the people the service sent is not named, so the list was not read.');
    try {
      people.push({
        rec: fromCompanyWire(filed, { company, kind: 'person', id }).sealed,
        handedOver: typeof row === 'object' && row !== null && 'handedOver' in row && row.handedOver === true
      });
    } catch (e) {
      if (!(e instanceof SealedRecordWireRefused)) throw e;
      refused.push({ id, why: e.message });
    }
  }
  return { people, refused };
};

/**
 * The people read's answer as one list, for a reader showing one table.
 * @throws when anybody in it does not read as a person record (`peopleServed` says who and why).
 */
export const peopleOnTheWire = (answer: unknown, company: string): PersonOnTheWire[] => {
  const { people, refused } = peopleServed(answer, company);
  if (refused.length > 0)
    throw new SealedRecordWireRefused(`person ${refused[0]!.id} does not read as a person record (${refused[0]!.why})`);
  return people;
};

/** A record on either list, as far as the payable check reads it. */
export type PayeeOnAList = Pick<
  RosterEmployee,
  'status' | 'payeeCode' | 'handedOverBy' | 'address' | 'wrappingPublicKey' | 'invitedAddress' | 'addressClaim'
> &
  PayableDates;

/** A vendor with no code yet: active, added by address, and paying exactly the typed address. */
const paidAtTheTypedAddress = (vendor: PayeeOnAList): string | null => {
  if (vendor.status !== 'active') return 'they are not active';
  if (vendor.invitedAddress === undefined || vendor.invitedAddress === null) {
    return 'they were added with no address and their wallet has not claimed one, so nothing names where to pay them';
  }
  return vendor.address?.bech32 === vendor.invitedAddress
    ? null
    : 'the address their record pays is not the one they were added by';
};

/** Anybody on either list once their wallet has handed over a code: everything in their record is what that code names. */
const paidAtWhatTheirWalletSigned = (person: PayeeOnAList, company: string): string | null => {
  if (person.status !== 'active') return 'they are not active';
  const code = person.payeeCode ?? null;
  if (code === null) return 'their record carries no code their own wallet signed for where they are paid';
  if (code.parts?.kind !== 'payee' || !joinCodeSignedBy(code))
    return "the code in their record is not a payee's code signed by their own wallet";
  if (code.company !== company) return 'the code in their record was signed for another company';
  if (person.handedOverBy === null || code.committeeKey.value.toLowerCase() !== person.handedOverBy.toLowerCase()) {
    return 'the code in their record was not signed by the wallet that handed it over';
  }
  if (person.address?.bech32 !== code.parts.address)
    return 'the address their record pays is not the one their code names';
  if ((person.wrappingPublicKey ?? '').toLowerCase() !== code.parts.payslipKey.toLowerCase()) {
    return 'the payslip key their record seals to is not the one their code names';
  }
  if (person.invitedAddress !== undefined && person.invitedAddress !== null) {
    if (code.parts.address !== person.invitedAddress)
      return 'their code names another address than the one they were added by';
    if (typedAddressIsShielded(person.invitedAddress)) {
      if (person.addressClaim !== undefined && person.addressClaim !== null) {
        return 'they were added by a private address, which is admitted on the fingerprint they read out, and their record rests on a claim of it that no device can check';
      }
      return null;
    }
    const claim = readAddressClaim(person.addressClaim);
    if (claim === null)
      return 'their record carries no claim, signed with the key of the address they were added by, that their wallet holds it';
    if (claim.address !== person.invitedAddress)
      return 'their claim is of another address than the one they were added by';
  }
  return null;
};

/**
 * Why an employee is not payable, or null: only an active person, paid at what their own wallet signed for this company (or an address-added payee as the payable rules allow), within their dates for the period.
 */
export const whyNotPayable = (person: PayeeOnAList, company: string, period?: string): string | null =>
  paidAtWhatTheirWalletSigned(person, company) ??
  payeeKeysRefusal(person.address) ??
  (period === undefined ? null : outsideTheirDates(person, period));

/** Why a vendor is not payable, or null: an employee's check once their wallet handed over a code; before that, payable only at a typed address. */
export const whyVendorNotPayable = (vendor: PayeeOnAList, company: string, period?: string): string | null => {
  const why =
    (vendor.payeeCode ?? null) === null ? paidAtTheTypedAddress(vendor) : paidAtWhatTheirWalletSigned(vendor, company);
  return why ?? payeeKeysRefusal(vendor.address) ?? (period === undefined ? null : outsideTheirDates(vendor, period));
};

/** What a seat may change about a person after they were invited. A field left out is left as it is; `null` takes a date away. */
export interface PersonChange {
  readonly pay?: { readonly amount: bigint; readonly from: string };
  readonly classification?: { readonly classification: EmployeeClassification; readonly from: string };
  readonly endDate?: string | null;
  readonly leavingDate?: string | null;
}

/** Who made a version and when: the filing seat's signing key, and a UTC moment off its device's clock. */
export interface MadeBy {
  readonly madeBy: Hex;
  readonly madeAt: string;
}

/** The first day after the latest month with a run past draft, each month read as a pay period; null when none has. */
export const firstDayNotRaised = (pastDraft: readonly string[]): string | null => {
  const latest = pastDraft.map(canonicalPeriod).sort().at(-1);
  if (latest === undefined) return null;
  const y = Number(latest.slice(0, 4));
  const m = Number(latest.slice(5));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
};

/**
 * The next version of a person with one change made, its pay lines appended (never rewritten) from no earlier than the month after the latest raised month.
 * @throws saying why the change is refused.
 */
export const personChanged = (
  person: RosterEmployee,
  change: PersonChange,
  pastDraft: readonly string[],
  made: MadeBy
): RosterEmployee => {
  if (
    change.pay === undefined &&
    change.classification === undefined &&
    change.endDate === undefined &&
    change.leavingDate === undefined
  ) {
    throw new Error('this changes nothing about them');
  }
  const from = firstDayNotRaised(pastDraft);
  const lineRefusal = (day: string, what: string): void => {
    if (!isCalendarDate(day))
      throw new Error(`the day a new ${what} applies from is a calendar date such as 2026-07-01`);
    if (from !== null && day < from) {
      throw new Error(
        `a run has been raised for ${pastDraft.at(-1)}, and months already raised are never paid differently: the new ${what} applies from ${from} or later. Back pay is paid as a separate one-off payment`
      );
    }
  };
  let next: RosterEmployee = { ...person, ...made };
  if (change.pay !== undefined) {
    if (typeof change.pay.amount !== 'bigint' || change.pay.amount <= 0n)
      throw new Error("a salary is above nothing, in the token's smallest unit");
    lineRefusal(change.pay.from, 'salary');
    next = { ...next, pay: [...payLinesOf(person), { amount: change.pay.amount, from: change.pay.from, ...made }] };
  }
  if (change.classification !== undefined) {
    if (change.classification.classification !== 'full-time' && change.classification.classification !== 'part-time') {
      throw new Error('an employee is full-time or part-time; somebody paid as a contractor is added as a vendor');
    }
    lineRefusal(change.classification.from, 'classification');
    const line: ClassificationLine = {
      classification: change.classification.classification,
      from: change.classification.from,
      ...made
    };
    next = { ...next, classifications: [...(person.classifications ?? []), line] };
  }
  for (const [field, said] of STOPS) {
    const day = change[field];
    if (day === undefined) continue;
    const why = stopDateRefusal(day, said, pastDraft);
    if (why !== null) throw new Error(why);
    next = { ...next, [field]: day };
  }
  const bad = datesOfTheRecordRefusal(next);
  if (bad !== null) throw new Error(bad);
  return next;
};

/** Why a version is not believed as made by the seat whose signature files it (`filer`), at one UTC moment, or null. */
export const madeByRefusal = (
  p: { readonly madeBy?: string; readonly madeAt?: string },
  filer: string | null
): string | null => {
  if (p.madeBy === undefined) return 'it does not name the seat that made it';
  if (typeof p.madeBy !== 'string' || filer === null || p.madeBy.toLowerCase() !== filer.toLowerCase()) {
    return 'the signer it names as making it is not the seat that filed it';
  }
  if (!isUtcMoment(p.madeAt)) return 'it does not say when it was made as one UTC moment';
  return null;
};

const versionRefusal = (
  n: number,
  before: RosterEmployee | null,
  person: RosterEmployee,
  filer: string | null
): string | null => {
  const made = madeByRefusal(person, filer);
  if (made !== null) return `version ${n} of their record: ${made}`;
  if (before !== null && (person.startDate !== before.startDate || person.baseAmount !== before.baseAmount)) {
    return `version ${n} of their record changes the start date or the amount they were hired at`;
  }
  const lines = (p: RosterEmployee) => ({ pay: payLinesOf(p), classifications: p.classifications ?? [] });
  const now = lines(person);
  const was = before === null ? { pay: [], classifications: [] } : lines(before);
  for (const [kind, said] of [
    ['pay', 'salary'],
    ['classifications', 'classification']
  ] as const) {
    const old = was[kind] as readonly { readonly madeBy: string | null; readonly madeAt: string | null }[];
    const all = now[kind] as readonly { readonly madeBy: string | null; readonly madeAt: string | null }[];
    if (all.length < old.length || old.some((line, j) => canonical(line) !== canonical(all[j]))) {
      return `version ${n} of their record does not keep the earlier ${said} lines as they were`;
    }
    const added = all.slice(old.length).filter(() => !(kind === 'pay' && person.pay === undefined));
    if (
      added.some((line) =>
        line.madeBy === null
          ? before !== null
          : line.madeBy.toLowerCase() !== (filer ?? '').toLowerCase() || line.madeAt !== person.madeAt
      )
    ) {
      return `version ${n} of their record: a ${said} line it adds names another signer or moment than the version`;
    }
  }
  return null;
};

/**
 * Why a person's newest version does not keep the history every earlier kept version made, or null, so no seat rewrites, drops or re-signs another seat's line.
 * @param versions every version a seat is believed to have filed, oldest first, each with its `filer`.
 */
export const personVersionsRefusal = (
  versions: readonly { readonly person: RosterEmployee; readonly filer: string | null }[]
): string | null => {
  if (versions.length === 0) return 'no version of them was read';
  let kept: RosterEmployee | null = null;
  let why: string | null = null;
  for (const [i, { person, filer }] of versions.entries()) {
    why = versionRefusal(i + 1, kept, person, filer);
    if (why === null) kept = person;
    else if (i === 0) return why;
  }
  return why;
};

/**
 * The people a screen is shown, as they are, when every active one is payable at what their own wallet signed.
 * @throws otherwise, so nobody is shown as paid at an address they did not give.
 */
export const onlyPayableWhenActive = <P extends RosterEmployee>(
  people: readonly P[],
  company: string
): readonly P[] => {
  for (const p of people) {
    const why = p.status === 'active' ? whyNotPayable(p, company) : null;
    if (why !== null)
      throw new Error(`${p.name} is active and not payable, because ${why}, so the people were not read.`);
  }
  return people;
};
