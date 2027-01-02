/** A payroll run drawn on this signer's device over one of the company's lists from its own records, then filed sealed and signed. */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import type { PayrollRound } from 'vaults-core/core/account.js';
import { type AssetRegistry, assets as theAssets } from 'vaults-core/core/assets.js';
import { type KeysHeld, sealingWith } from 'vaults-core/core/company-key.js';
import { type Hex, randomBytes } from 'vaults-core/core/crypto.js';
import { datesOfTheRecordRefusal, earliestStopOf, outsideTheirDates } from 'vaults-core/core/payable-days.js';
import { becauseOf } from 'vaults-core/core/refused-because.js';
import { isLiveRound } from 'vaults-core/core/retry-cover.js';
import {
  amountOnTheRun,
  assembledRun,
  peopleDrawn,
  peopleOnTheRun,
  recordSkipsEach,
  refuseAPayrollThatMayBeOnChain,
  refuseAPeriodAlreadyRaised,
  samePeriod,
  withNumberedExtras
} from 'vaults-core/core/run-drawing.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { canonicalPeriod, listOfRun, openSealedRun, runsOfList, sealedRunOf } from 'vaults-core/core/run-legs.js';
import type { PayrollRun, RunList, RunRepeatRecord, RunSkip, SealedProposal } from 'vaults-core/core/types.js';
import { vendorAmountOnTheRun } from 'vaults-core/core/vendor-record.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import type { CompanyView, RecordReadAt } from './company-view.js';
import { keysByPurpose } from './keys-by-purpose.js';
import { type ListPayee, type PayeesHere, payeesHere, twoEntriesAtOneAddress } from './payees-here.js';
import { payrollRoundsHere } from './payroll-rounds-here.js';
import { filedWithItsEntries, type RecordsEntered } from './record-entered-here.js';
import { type CompanyRecordsHere, proposalsListedHere, runsListedHere } from './run-rebuilt-here.js';

/** What drawing a run on this device needs. */
export interface RunDrawDoors {
  /** The step's view of the company: the run is filed through its write, after its check that nothing moved. */
  readonly view: { current(): Pick<CompanyView<unknown>, 'write' | 'readBefore'> };
  readonly accountId: string;
  readonly viewingKey: KeysHeld;
  /** The key epoch a bare key seals under; the company's keys seal at the epoch in force. */
  readonly keyEpoch: number;
  /** This seat's filing key: the one its directory entry names. */
  readonly signingSecret: Hex;
  /** The company's account on the chain and its label, as its record names them: what each payslip names. */
  readonly company: { readonly account: string | null; readonly label: CompanyLabel | null };
  /** The company's records, read afresh: its people and its vendors as this device believes them, its runs and its proposals. */
  readonly records: Pick<
    CompanyRecordsHere,
    'people' | 'vendors' | 'runs' | 'directory' | 'roundsOnChain' | 'roundIdentity'
  > & { readonly proposals: () => Promise<readonly SealedProposal[]> };
  /** Who is confirming what the run leaves out or repeats: the signed-in person's name. */
  readonly by: string;
  readonly registry?: AssetRegistry;
  readonly now?: () => string;
  /** The one filing call, bound to this company and this seat: the run drawn here is entered in the company's records. */
  readonly entered: RecordsEntered;
}

/** What the person drawing the run asked for. */
interface RunAsked {
  readonly period: string;
  /** The list the run pays: the employees (when absent), or the vendors paid monthly. */
  readonly list?: RunList;
  /** The people chosen, when not everybody is. */
  readonly employeeIds?: readonly string[];
  /** Everybody the run would leave out, named, and why. */
  readonly skipPending?: { readonly employeeIds: readonly string[]; readonly reason: string };
  /** Every run for the month already raised, named, and why this one pays again; who it pays as a numbered extra. */
  readonly repeats?: {
    readonly runIds: readonly string[];
    readonly reason: string;
    readonly extra?: readonly string[];
  };
}

/** Why a run was not drawn on this device. Nothing was filed. */
export class RunNotDrawnHere extends Error {
  constructor(why: string) {
    super(`${why} Nothing was filed.`);
    this.name = 'RunNotDrawnHere';
  }
}

const RUN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
/** A new run's name: `run_` and twelve characters this device drew at random. */
const newRunId = (random: (n: number) => Uint8Array = randomBytes): string =>
  `run_${Array.from(random(12), (b) => RUN_ALPHABET[b & 63]).join('')}`;

/**
 * The confirmation a repeat carries: every run already raised for the month, or whose proposal may still be live, with
 * who confirmed it and why. Only runs the records hold are named.
 */
const confirmedRepeatHere = (
  period: string,
  runs: readonly PayrollRun[],
  rounds: readonly PayrollRound[],
  ack: NonNullable<RunAsked['repeats']>,
  by: string,
  at: string
): RunRepeatRecord | undefined => {
  const live = rounds.filter(isLiveRound);
  const expected = new Set(
    runs
      .filter((r) => samePeriod(r.period, period) && (r.status !== 'draft' || live.some((x) => x.runId === r.id)))
      .map((r) => r.id)
  );
  const named = new Set(ack.runIds);
  const unnamed = [...expected].filter((id) => !named.has(id));
  if (unnamed.length) {
    const describe = (id: string): string => {
      const r = runs.find((x) => x.id === id)!;
      return `the ${r.status === 'draft' ? 'draft' : 'raised'} run for ${r.period} (${r.employees.length} ${r.employees.length === 1 ? 'person' : 'people'})`;
    };
    throw new RunNotDrawnHere(
      `this confirmation leaves out ${unnamed.map(describe).join(', ')}. A repeat is confirmed by naming every run ` +
        `for ${period} that has been raised. Name all of them and confirm again.`
    );
  }
  const extra = [...named].filter((id) => !expected.has(id));
  if (extra.length) {
    throw new RunNotDrawnHere(
      `${extra.join(', ')} ${extra.length === 1 ? 'was' : 'were'} confirmed as repeated and this run ` +
        `does not repeat ${extra.length === 1 ? 'it' : 'them'}, so the list that was read is not the list this run would act ` +
        'on. Take the confirmation again against what this run actually repeats.'
    );
  }
  if (expected.size === 0) return undefined;
  if (!by.trim()) throw new RunNotDrawnHere('a repeated payroll has to be attributable to somebody.');
  if (!ack.reason.trim())
    throw new RunNotDrawnHere('say why this run repeats another; a blank reason is not a record.');
  return { of: [...expected].sort(), reason: ack.reason, by, at };
};

/** Refusals of the shared rules come back as this device's refusal, with nothing filed. */
const drawn = <T>(make: () => T): T => {
  try {
    return make();
  } catch (e) {
    if (e instanceof RunNotDrawnHere) throw e;
    throw new RunNotDrawnHere(`${messageOf(e)}.`.replace(/\.\.$/u, '.'));
  }
};

/**
 * The list's people for `period` as this device believes them, anyone outside their dates set aside in `datedOut` with
 * why; refused by name for anyone not payable at what their own wallet signed, not believed, or with dates out of order.
 */
const peopleToDrawOver = (
  here: PayeesHere & { readonly refused?: readonly { readonly id: string; readonly why: string }[] },
  asked: RunAsked,
  period: string
): { all: ListPayee[]; handedOver: Set<string>; datedOut: { person: RunSkip; reason: string }[] } => {
  const chosen = (id: string) => asked.employeeIds === undefined || asked.employeeIds.includes(id);
  const broken = [...here.people, ...here.notPayable.map((p) => p.here)]
    .filter((p) => p.person.status !== 'leaver' && chosen(p.person.id))
    .map((p) => ({ name: p.person.name, why: datesOfTheRecordRefusal(p.person) }))
    .filter((p) => p.why !== null);
  if (broken.length > 0) {
    throw new RunNotDrawnHere(
      `${broken.map((p) => `${p.name}: ${p.why}`).join('; ')}. A run is drawn only over records whose dates ` +
        'are calendar dates, in order, so whether they are paid for the month cannot be said. Put their record right, or mark ' +
        'them a leaver, and draw the run again.'
    );
  }
  const datedOut: { person: RunSkip; reason: string }[] = [];
  const setAside = (p: PayeesHere['people'][number], why: string): false => {
    datedOut.push({
      person: { employeeId: p.person.id, name: p.person.name, waiting: 'outside their dates' },
      reason: `${p.person.name} is not paid for ${period}: ${why}`
    });
    return false;
  };
  const inTheirDates = (p: PayeesHere['people'][number]): boolean => {
    if (p.person.status === 'leaver') {
      /* A leaver who never had an address was never paid: an invitation withdrawn, drawn over by no run and named by none. */
      if (!p.person.address) return false;
      if (earliestStopOf(p.person) === null)
        return setAside(
          p,
          'they were made a leaver with no leaving date or end date, so the days they worked are not known'
        );
    }
    const why = outsideTheirDates(p.person, period);
    return why === null ? true : setAside(p, why);
  };
  const people = here.people.filter(inTheirDates);
  const notPayableInDates = here.notPayable.filter((p) => inTheirDates(p.here));
  const notPayable = notPayableInDates.filter((p) => chosen(p.here.person.id));
  if (notPayable.length > 0) {
    throw new RunNotDrawnHere(
      `${notPayable.map((p) => `${p.here.person.name} cannot be paid: ${p.why}`).join('; ')}. A run pays ` +
        'each person only at the address and payslip key their own wallet signed. Ask them to give their code again, or mark ' +
        'them a leaver, and draw the run again.'
    );
  }
  const unread = here.notBelieved.filter(chosen);
  const unreadable = (here.refused ?? []).filter((r) => chosen(r.id));
  if (unreadable.length > 0) {
    throw new RunNotDrawnHere(
      `${unreadable.length} of the company's people ${unreadable.length === 1 ? 'has a record' : 'have records'} ` +
        `this device cannot read as a person's record (${unreadable.map((r) => r.why).join('; ')}), so it cannot say whether they should be paid. ` +
        "A record that does not open here is read on a seat's device that holds the key it was sealed under: draw the run there."
    );
  }
  if (unread.length > 0) {
    throw new RunNotDrawnHere(
      `${unread.length} of the company's people ${unread.length === 1 ? 'has a record' : 'have records'} ` +
        'filed by a seat this device does not believe, so this device cannot say whether they should be paid. Ask a signer of ' +
        'the company to file their record again, or reload the page.'
    );
  }
  /* Somebody not payable and not chosen is still on the roster: leaving them out is named like leaving anybody out. */
  const everybody = [...people, ...notPayableInDates.map((p) => p.here)];
  /* A leaver within their dates is paid for the days before they left, as anybody active is. */
  return {
    all: everybody.map((p) => (p.person.status === 'leaver' ? { ...p.person, status: 'active' as const } : p.person)),
    handedOver: new Set(everybody.filter((p) => p.handedOver).map((p) => p.person.id)),
    datedOut
  };
};

/** A vendor list as a monthly run draws over it: only vendors paid by monthly terms, so one-off vendors are never left out. */
const paidMonthly = (here: PayeesHere): PayeesHere => {
  const monthly = (p: { readonly person: ListPayee }) => !('terms' in p.person) || p.person.terms.kind === 'monthly';
  return { ...here, people: here.people.filter(monthly), notPayable: here.notPayable.filter((n) => monthly(n.here)) };
};

/** What one payee is paid on a run for `period`: an employee their salary line in force, a vendor their monthly terms. */
const specOf = (p: ListPayee, period: string) =>
  'terms' in p
    ? { name: p.name, asset: p.terms.kind === 'monthly' ? p.terms.asset : '', amount: vendorAmountOnTheRun(p, period) }
    : { name: p.name, asset: p.asset, amount: amountOnTheRun(p, period) };

/** The list's runs this device can open, and the payroll rounds the company wrote down, as read at `at`. */
const runsAndRoundsHere = async (
  doors: RunDrawDoors,
  list: RunList,
  at: string
): Promise<{ runs: PayrollRun[]; rounds: PayrollRound[] }> => {
  const [sealedRuns, proposals] = await Promise.all([
    runsListedHere(doors.records),
    proposalsListedHere(doors.records)
  ]);
  const runs = runsOfList(
    sealedRuns
      .filter((r) => r.accountId === doors.accountId)
      .map((r) => openSealedRun(r, keysByPurpose(doors.viewingKey).at(r.keyEpoch))),
    list
  );
  const rounds = payrollRoundsHere(proposals, doors.accountId, doors.viewingKey, {
    identity: doors.records.roundIdentity,
    nowInSeconds: BigInt(Math.floor(Date.parse(at) / 1000))
  });
  return { runs, rounds };
};

/**
 * Draws a run for `asked.period` over one list, reading only and filing nothing; refused when someone left out is not
 * confirmed, someone is not payable, nobody is left, or the month on that list was raised and this is no repeat.
 */
export async function runDrawnHere(doors: RunDrawDoors, asked: RunAsked): Promise<PayrollRun> {
  const period = drawn(() => canonicalPeriod(asked.period));
  const at = (doors.now ?? (() => new Date().toISOString()))();
  const assets = doors.registry ?? theAssets;
  const list: RunList = asked.list ?? 'employees';
  const [read, { runs, rounds }] = await Promise.all([
    payeesHere(doors.records, list).catch((e: unknown) => {
      throw new RunNotDrawnHere(becauseOf(e));
    }),
    runsAndRoundsHere(doors, list, at)
  ]);
  const here = list === 'vendors' ? paidMonthly(read) : read;
  const { all, handedOver, datedOut } = peopleToDrawOver(here, asked, period);
  const skip =
    asked.skipPending === undefined
      ? undefined
      : { employeeIds: [...asked.skipPending.employeeIds], reason: asked.skipPending.reason, by: doors.by };
  const { roster, leftOut } = drawn(() => peopleDrawn(all, asked.employeeIds, skip, (e) => handedOver.has(e.id)));
  if (list === 'vendors') {
    const twice = twoEntriesAtOneAddress(roster);
    if (twice !== null) throw new RunNotDrawnHere(`${twice}. Mark one of them a leaver, and draw the run again.`);
  }
  const repeated =
    asked.repeats === undefined ? undefined : confirmedRepeatHere(period, runs, rounds, asked.repeats, doors.by, at);
  if (repeated === undefined) {
    drawn(() => refuseAPeriodAlreadyRaised(period, runs));
    drawn(() => refuseAPayrollThatMayBeOnChain(period, runs, rounds));
  }
  const runId = newRunId();
  const left = [
    ...(leftOut && skip ? leftOut.map((person) => ({ person, by: skip.by, reason: skip.reason })) : []),
    ...datedOut.map((d) => ({ ...d, by: doors.by }))
  ];
  const skips = left.length > 0 ? drawn(() => recordSkipsEach(runId, left, at)) : undefined;
  const { employees, payslips } = drawn(() =>
    peopleOnTheRun({
      runId,
      period,
      specs: roster.map((e) => specOf(e, period)),
      roster,
      assets,
      company: doors.company
    })
  );
  const repeats = drawn(() =>
    withNumberedExtras(
      period,
      employees,
      repeated,
      [...(asked.repeats?.extra ?? [])],
      runs,
      (id) => all.find((p) => p.id === id)?.name ?? null
    )
  );
  return assembledRun({
    runId,
    accountId: doors.accountId,
    period,
    employees,
    payslips,
    ...(skips ? { skips } : {}),
    ...(repeats ? { repeats } : {}),
    list
  });
}

/**
 * Files a run that `runDrawnHere` drew earlier. Time passes while a person confirms it, so the runs and proposals are
 * read again first: the month must still be open and the records unchanged (`drawnFrom`). Returns the run as filed.
 */
export async function fileRunDrawnHere(
  doors: RunDrawDoors,
  run: PayrollRun,
  drawnFrom: readonly RecordReadAt[]
): Promise<PayrollRun> {
  return drawRunHere(doors, { period: run.period, list: listOfRun(run) }, run, drawnFrom);
}

/** The records of the people on `list` a draw read through `view`, each at the newest version the view served of it. */
export const drawnFromIn = (view: Pick<CompanyView<unknown>, 'carried'>, list: RunList): readonly RecordReadAt[] => {
  const read = view.carried();
  const kind = list === 'vendors' ? 'vendor' : 'person';
  return read
    .names()
    .filter((n) => n.store === 'company' && n.kind === kind)
    .map((name) => ({ name, version: read.versionOf(name)! }));
};

/** The run drawn earlier, once its month is read again and is still open for it; refused, with nothing filed, otherwise. */
const stillOpenFor = async (doors: RunDrawDoors, run: PayrollRun): Promise<PayrollRun> => {
  if (run.repeats !== undefined) throw new RunNotDrawnHere('a repeated run is filed only where it was drawn.');
  const at = (doors.now ?? (() => new Date().toISOString()))();
  const { runs, rounds } = await runsAndRoundsHere(doors, listOfRun(run), at);
  drawn(() => refuseAPeriodAlreadyRaised(run.period, runs));
  drawn(() => refuseAPayrollThatMayBeOnChain(run.period, runs, rounds));
  return run;
};

/**
 * Draws a run for `asked.period` over one list and files it sealed and signed, or with `confirmed` files that earlier
 * draw once its month is still open and its records unchanged (`drawnFrom`). Refused as `runDrawnHere` refuses.
 */
export async function drawRunHere(
  doors: RunDrawDoors,
  asked: RunAsked,
  confirmed?: PayrollRun,
  drawnFrom: readonly RecordReadAt[] = []
): Promise<PayrollRun> {
  const run = confirmed === undefined ? await runDrawnHere(doors, asked) : await stillOpenFor(doors, confirmed);
  const sealing = sealingWith(doors.viewingKey, doors.keyEpoch);
  const filing = signRunFiling(doors.accountId, sealedRunOf(run, sealing.key, sealing.epoch), doors.signingSecret);
  const view = doors.view.current();
  view.readBefore(drawnFrom);
  await filedWithItsEntries(doors.entered, [{ store: 'run', run: filing }], (entering) =>
    view.write([{ to: 'run', body: { run: filing }, entering }])
  );
  return run;
}

/** What a run pays and to whom, in order: each person's id, name, payslip key, slip, currency, amount, form and where they are paid. */
const peopleOf = (run: PayrollRun): string =>
  JSON.stringify(
    run.employees.map((e) => [
      e.id,
      e.name,
      e.wrappingPublicKey ?? null,
      e.slip ?? null,
      e.asset,
      e.amount.toString(),
      e.form ?? null,
      e.paidTo ?? null
    ])
  );

/** Who a run sets aside, in order, and why. */
const setAsideOf = (run: PayrollRun): string =>
  JSON.stringify((run.skips?.people ?? []).map((p) => [p.employeeId, p.name, p.waiting]));

/**
 * Whether `kept`, a run read back from the company's records, pays the same people as `made`, the run a person
 * confirmed: the same people in the same order at the same pay, and the same people set aside.
 */
export const samePeopleAsDrawn = (kept: PayrollRun, made: PayrollRun): boolean =>
  kept.id === made.id &&
  kept.period === made.period &&
  listOfRun(kept) === listOfRun(made) &&
  peopleOf(kept) === peopleOf(made) &&
  setAsideOf(kept) === setAsideOf(made);
