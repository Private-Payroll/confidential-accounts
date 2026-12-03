/** The people and vendors a run pays, as this device believes and would pay them, and what each is paid on a run. */

import type { AssetRegistry } from '../../../src/core/assets.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import { earliestStopOf, outsideTheirDates, periodsPastDraft } from '../../../src/core/payable-days.js';
import { amountOnTheRun, runsWithALiveRound } from '../../../src/core/run-drawing.js';
import { factsOfThePaid, listOfRun, openSealedRun } from '../../../src/core/run-legs.js';
import type {
  Employee,
  PayrollRun,
  RosterEmployee,
  RunList,
  SealedProposal,
  SealedRun
} from '../../../src/core/types.js';
import { vendorAmountOnTheRun, type VendorRecord } from '../../../src/core/vendor-record.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import type { PaymentFacts } from '../../../src/midnight/payout-tree.js';
import { keysByPurpose } from './keys-by-purpose.js';
import { payrollRoundsHere } from './payroll-rounds-here.js';
import {
  type CompanyRecordsHere,
  proposalsListedHere,
  refuseARunNoSeatFiled,
  RunNotReadHere,
  runsListedHere
} from './run-rebuilt-here.js';

/** Somebody a run pays, as this device read them: an employee's record or a vendor's entry. */
export type ListPayee = RosterEmployee | VendorRecord;

/** Whether `p` is a vendor's entry: only a vendor entry carries payment terms, and a person record never does (`openPerson`). */
const isVendor = (p: ListPayee): p is VendorRecord => 'terms' in p;

/**
 * **ONE OF THE COMPANY'S LISTS, AS THIS DEVICE BELIEVES IT**: the people it would pay, those whose record it does not
 * believe, and those it believes and would not pay, with why. The employees' list is `PeopleHere` as read.
 */
export interface PayeesHere {
  readonly list?: RunList;
  readonly people: readonly { readonly person: ListPayee; readonly handedOver?: boolean }[];
  readonly notBelieved: readonly string[];
  readonly notPayable: readonly {
    readonly here: { readonly person: ListPayee; readonly handedOver?: boolean };
    readonly why: string;
  }[];
}

/**
 * **THE LIST `list` AS THIS DEVICE READS IT**: the employees from `records.people`, the vendors from `records.vendors`.
 * Refused when the page cannot read the company's vendors, so a vendor run is never checked against the employees.
 */
export async function payeesHere(
  records: Pick<CompanyRecordsHere, 'people' | 'vendors'>,
  list: RunList
): Promise<PayeesHere> {
  if (list === 'employees') return { list, ...(await records.people()) };
  if (records.vendors === undefined) {
    throw new RunNotReadHere(
      "This page cannot read the company's vendors, so it cannot check a run that pays them. Reload the page to " +
        'get the current version.'
    );
  }
  const read = await records.vendors();
  return {
    list,
    people: read.vendors.map((v) => ({ person: v.vendor, handedOver: v.handedOver === true })),
    notBelieved: read.notBelieved,
    notPayable: read.notPayable.map((n) => ({
      here: { person: n.here.vendor, handedOver: n.here.handedOver === true },
      why: n.why
    }))
  };
}

/**
 * What each of `paid` is paid on `run`, from the run's own list as this device believes and would pay it. A payee it would
 * not pay, outside their dates, or paid another amount than their record holds is refused with `whatToDo`.
 */
export async function payableFactsHere(
  records: CompanyRecordsHere,
  run: Pick<PayrollRun, 'period' | 'list'>,
  paid: readonly Employee[],
  whatToDo: string,
  whyNot: string
): Promise<PaymentFacts[]> {
  return payableFactsOf(
    await payeesHere(records, listOfRun(run)),
    paid,
    whatToDo,
    whyNot,
    records.registry,
    run.period
  );
}

/**
 * The months with a run past draft on `list`, counting a draft whose round is live on the chain (`runsWithALiveRound`).
 * A run this device cannot open counts on both lists, so a change to one of these months is refused, never let through.
 */
export async function periodsPastDraftHere(
  records: Pick<CompanyRecordsHere, 'runs' | 'directory' | 'roundsOnChain' | 'roundIdentity'> & {
    readonly proposals: () => Promise<readonly SealedProposal[]>;
  },
  accountId: string,
  viewingKey: KeysHeld,
  now: Date = new Date(),
  list: RunList = 'employees'
): Promise<string[]> {
  const believed: SealedRun[] = [];
  for (const sealed of await runsListedHere(records)) {
    if (sealed.accountId !== accountId) continue;
    try {
      await refuseARunNoSeatFiled(records, accountId, sealed);
    } catch (e) {
      if (!(e instanceof RunNotReadHere)) throw e;
      continue;
    }
    let paysIt = true;
    try {
      paysIt = listOfRun(openSealedRun(sealed, keysByPurpose(viewingKey).at(sealed.keyEpoch))) === list;
    } catch {
      /* unread: counted */
    }
    if (paysIt) believed.push(sealed);
  }
  const rounds = payrollRoundsHere(await proposalsListedHere(records), accountId, viewingKey, {
    identity: records.roundIdentity,
    nowInSeconds: BigInt(Math.floor(now.getTime() / 1000))
  });
  return periodsPastDraft([
    ...believed,
    ...runsWithALiveRound(believed, rounds).map((r) => ({ ...r, status: 'proposed' as const }))
  ]);
}

/**
 * Why two of `vendors` are one payee, or null: two vendor entries paid at one address are one vendor entered twice,
 * and a run over both would pay that address twice. Names both.
 */
export const twoEntriesAtOneAddress = (
  vendors: readonly Pick<VendorRecord, 'id' | 'name' | 'address'>[]
): string | null => {
  const seen = new Map<string, Pick<VendorRecord, 'name'>>();
  for (const v of vendors) {
    if (v.address === null) continue;
    const at = v.address.bech32.toLowerCase();
    const first = seen.get(at);
    if (first !== undefined)
      return `${first.name} and ${v.name} are two vendor entries paid at one address, so a run over both pays it twice`;
    seen.set(at, v);
  }
  return null;
};

/** `payableFactsHere`, over the list this device has already read. */
export function payableFactsOf(
  people: PayeesHere,
  paid: readonly Employee[],
  whatToDo: string,
  whyNot: string,
  registry: AssetRegistry | undefined,
  period: string
): PaymentFacts[] {
  const payable = new Map<string, ListPayee>(people.people.map((p) => [p.person.id, p.person]));
  const refusedHere = new Set([...people.notBelieved, ...people.notPayable.map((n) => n.here.person.id)]);
  const notHere = paid.find((e) => refusedHere.has(e.id));
  if (notHere !== undefined) {
    throw new RunNotReadHere(
      `${notHere.name} is on this run, and this device does not believe their record or would not ` +
        `pay them at the address it holds. ${whatToDo}`
    );
  }
  for (const e of paid) {
    const person = payable.get(e.id);
    if (person !== undefined && person.status === 'leaver' && earliestStopOf(person) === null) {
      throw new RunNotReadHere(
        `${e.name} is on this run for ${period}, and was made a leaver with no leaving date or end date, so the days they worked are not known. ${whatToDo}`
      );
    }
    const outside = person === undefined ? null : outsideTheirDates(person, period);
    if (outside !== null)
      throw new RunNotReadHere(
        `${e.name} is on this run for ${period}, and is not payable for any day of it: ${outside}. ${whatToDo}`
      );
    if (person === undefined) continue;
    if (isVendor(person)) {
      let amount: bigint;
      try {
        amount = vendorAmountOnTheRun(person, period);
      } catch (err) {
        throw new RunNotReadHere(`${e.name} is on this run for ${period}, and ${messageOf(err)}. ${whatToDo}`, {
          cause: err
        });
      }
      const { terms } = person;
      if (terms.kind !== 'monthly' || e.asset.toLowerCase() !== terms.asset.toLowerCase()) {
        throw new RunNotReadHere(
          `${e.name} is on this run for ${period} in another token than their terms name. ${whatToDo}`
        );
      }
      if (e.amount !== amount) {
        throw new RunNotReadHere(
          `${e.name} is on this run for ${period} at ${e.amount}, and their terms are ${amount} a month. ${whatToDo}`
        );
      }
      continue;
    }
    let line: bigint;
    try {
      line = amountOnTheRun(person, period);
    } catch (err) {
      throw new RunNotReadHere(`${e.name} is on this run for ${period}, and ${messageOf(err)}. ${whatToDo}`, {
        cause: err
      });
    }
    if (e.amount !== line) {
      throw new RunNotReadHere(
        `${e.name} is on this run for ${period} at ${e.amount}, and the salary their record holds for it is ${line}. ${whatToDo}`
      );
    }
  }
  const twice = twoEntriesAtOneAddress(
    paid.map((e) => payable.get(e.id)).filter((p): p is VendorRecord => p !== undefined && isVendor(p))
  );
  if (twice !== null)
    throw new RunNotReadHere(`${twice}. Mark one of them a leaver, and draw the run again. ${whatToDo}`);
  try {
    /* A leaver within their dates is paid for the days before they left, as anybody active is: the dates were checked above. */
    return factsOfThePaid(
      paid,
      (id) => {
        const p = payable.get(id);
        return p?.status === 'leaver' ? { ...p, status: 'active' as const } : p;
      },
      registry
    );
  } catch (e) {
    throw new RunNotReadHere(`${messageOf(e).replace(/\.?\s*$/u, '.')} ${whyNot}`, { cause: e });
  }
}
