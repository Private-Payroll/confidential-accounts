/** How a payroll run is drawn: who it pays, who it leaves out, what it repeats and the payslip each person is sealed. */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import { decide, emptyRegister } from '../midnight/run-skips.js';
import type { PayrollRound } from './account.js';
import { type AssetId, type AssetRegistry, type LedgerForm, ledgerFormOf, subtotals } from './assets.js';
import { canonical, type Hex, newSymmetricKey, seal, utf8, wrapKey } from './crypto.js';
import { VENDOR_ID } from './invitation.js';
import { payrollPayee } from './movement.js';
import { payLineFor } from './payable-days.js';
import { NO_COMPANY, NO_LABEL, NO_LEAF, payslipDigestOf, untilText } from './payslip-open.js';
import { isLiveRound } from './retry-cover.js';
import { canonicalPeriod } from './run-legs.js';
import type { Employee, PayrollRun, RosterEmployee, RunList, RunRepeatRecord, RunSkip, RunSkips } from './types.js';

export interface EmployeeSpec {
  name: string;
  /** What moves for this person. */
  asset: AssetId;
  /** In the asset's smallest unit. */
  amount: bigint;
}

/** What an admin says to run payroll without somebody on it: the names, who accepts it and why, never a bare flag that drops people unread. */
export interface SkipAcknowledgement {
  /**
   * The same set as the people this run would leave out, neither more nor fewer; compared as a set,
   * so order and a repeated id do not matter.
   */
  employeeIds: string[];
  /** Who accepts it. The served routes take it from the signed-in caller, never from the request body. */
  by: string;
  /** Why, in their words; a blank reason is refused by `decide`. */
  reason: string;
}

/**
 * The run's record of who it left out, every rule asked of `decide`, so nothing is drawn with an unsigned skip.
 * @throws when the acknowledgement is unattributed, its reason blank or an index outside the run.
 */
export const recordSkips = (runId: string, people: RunSkip[], ack: SkipAcknowledgement, at: string): RunSkips => {
  let decisions = emptyRegister(runId, people.length);
  people.forEach((_person, index) => {
    decisions = decide(decisions, {
      index,
      skip: true,
      by: ack.by,
      at,
      // The operator's words alone: a composed reason is never blank, so `decide`'s blank check could
      // never fail. What the system measured travels beside it in `people[index].waiting`.
      reason: ack.reason
    });
  });
  return { people, decisions };
};

/** The same record when each person left out has their own reason; built through `decide` as `recordSkips` is. */
export const recordSkipsEach = (
  runId: string,
  left: readonly { readonly person: RunSkip; readonly by: string; readonly reason: string }[],
  at: string
): RunSkips => {
  let decisions = emptyRegister(runId, left.length);
  left.forEach((l, index) => {
    decisions = decide(decisions, { index, skip: true, by: l.by, at, reason: l.reason });
  });
  return { people: left.map((l) => l.person), decisions };
};

/** What an admin says to draw up a run that repeats another (two runs over the same people are two unrelated sets of payments): the runs, who accepts it and why. */
export interface RepeatAcknowledgement {
  /** The same set as the runs this one repeats. */
  runIds: string[];
  /** Roster entries this run pays again for the month as the next numbered extra; absent means none. */
  extra?: string[];
  /** Who accepts it. The served routes take it from the signed-in caller, never from the request body. */
  by: string;
  /** Why, in their words. A blank reason is refused. */
  reason: string;
  /** How many of the chain's completed payments the company's records cannot account for, as read; absent means none. */
  chainPayments?: number;
}

interface RepeatedRun {
  run: PayrollRun;
  state: 'on chain' | 'raised, not confirmed by the chain' | 'withdrawn' | 'drawn up, not raised';
}

/** A period's month, or the period as written when it names none. */
const canonicalOrAsWritten = (period: string): string => {
  try {
    return canonicalPeriod(period);
  } catch {
    return period;
  }
};

export const samePeriod = (a: string, b: string): boolean => canonicalOrAsWritten(a) === canonicalOrAsWritten(b);

/** What a run pays as one comparable value: names, assets and amounts, in any order. */
export const contentOf = (people: { name: string; asset: AssetId; amount: bigint }[]): string =>
  JSON.stringify(
    people
      .map((p): [string, string, string] => [p.name, p.asset, String(p.amount)])
      .sort((a, b) =>
        a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0
      )
  );

export const repeatRefusal = (period: string, found: RepeatedRun[]): string =>
  `this run pays the same people the same amounts for ${period} as ` +
  `${found.map((f) => `run ${f.run.id} (${f.state})`).join(', ')}. The chain refuses a second salary ` +
  `payment to the same roster entry for ${period}, unless it is raised as a numbered extra, so ` +
  'whichever run pays first is paid and the other collects approvals and a fee for payments the chain ' +
  'will refuse. Somebody on the roster twice can still be paid twice. If an earlier run failed and it is ' +
  'not known whether it reached the chain, do not draw it up again. Raise that run again unchanged ' +
  "instead - it keeps its people's payment secrets, so nobody on it can be paid twice, and a " +
  'round of it that may already be on chain is asked about rather than opened again - or raise a ' +
  'retry on it for the people it did not reach. ' +
  `If this really is a second payment, confirm it by naming ${found.map((f) => f.run.id).join(', ')} ` +
  'back with a reason, and name the people it pays again as a numbered extra.';

/**
 * Where a person on a run is paid, as their roster entry has it; null with no entry.
 * @throws when the entry beside them on the run is somebody else's.
 */
export const paidToOf = (spec: EmployeeSpec, existing?: RunPayee): string | null => {
  if (!existing) return null;
  if (existing.name !== spec.name) {
    throw new Error(
      `the roster entry beside ${spec.name} on this run is ${existing.name}. ` +
        "Refusing rather than printing one payee's address on another's payslip."
    );
  }
  return existing.address?.bech32 ?? null;
};

/**
 * Seals one receipt to the payee's key, carrying their nonce and blinding but never the run's salt or path; with `paid` null it writes a same-length stand-in.
 */
export function sealReceipt(
  runId: string,
  publicKey: Hex,
  company: string | null,
  paid: { nonce: Hex; blinding: Hex; until: bigint | null } | null,
  /** The company label the payee's account is read at. */
  label: string | null
): NonNullable<PayrollRun['payslips'][number]['receipt']> {
  const key = newSymmetricKey();
  const sealed = seal(
    canonical({
      runId,
      nonce: paid ? paid.nonce.toLowerCase() : NO_LEAF,
      blinding: paid ? paid.blinding.toLowerCase() : NO_LEAF,
      company: company === null ? NO_COMPANY : company.toLowerCase(),
      label: label === null ? NO_LABEL : label,
      until: untilText(paid ? paid.until : null)
    }),
    key
  );
  return { wrapped: wrapKey(key, publicKey), sealed };
}

/** Every payslip is sealed at this many bytes, so its length says nothing about the name or amount inside. */
export const SLIP_BYTES = 1024;

/** A slip's text padded to `SLIP_BYTES`; refuses a longer one rather than seal a slip whose length stands out. */
const slipTextOf = (contents: Record<string, unknown>, name: string): string => {
  const text = canonical(contents);
  const bytes = utf8(text).length;
  if (bytes > SLIP_BYTES) {
    throw new Error(
      `${name}'s payslip would be ${bytes} bytes, more than the ${SLIP_BYTES} every payslip is sealed at, ` +
        'so its length would set it apart. Nothing was drawn. Shorten the name on their record, then draw the run again.'
    );
  }
  return text + ' '.repeat(SLIP_BYTES - bytes);
};

/** Somebody a run can pay: an employee's record or a vendor's entry, read for what a run needs. */
export type RunPayee = Pick<
  RosterEmployee,
  'id' | 'name' | 'status' | 'address' | 'wrappingPublicKey' | 'payslipKeyFrom'
>;

/**
 * Who a run drawn from one list pays, and who it leaves out on the record.
 * @param all the list's people.
 * @param employeeIds the subset chosen, when one is.
 * @param skipPending the confirmation, by name and with a reason, of everybody it would leave out.
 * @param isWaitingOnUs whether a pending person's handover waits on an admin rather than on them.
 * @throws when anybody left out is not confirmed, the confirmation names somebody who is not left out, or nobody is left to pay.
 */
export function peopleDrawn<P extends RunPayee>(
  all: readonly P[],
  employeeIds: readonly string[] | undefined,
  skipPending: SkipAcknowledgement | undefined,
  isWaitingOnUs: (e: P) => boolean
): { readonly roster: P[]; readonly leftOut?: RunSkip[] } {
  const asked = all.filter((e) => !employeeIds || employeeIds.includes(e.id));
  // Active people the subset leaves out are recorded as not chosen, exactly as pending people are.
  const notChosen = employeeIds ? all.filter((e) => e.status === 'active' && !employeeIds.includes(e.id)) : [];

  // Refused by default: escrowing someone's pay before they have set up is worse than a delay.
  // Two pending states are named apart, waiting on them and waiting on us, so an operator keeps reading.
  const pending = asked.filter((e) => e.status === 'pending');
  // The people, not the index: the index is minted with the run's id (`mint`).
  let leftOut: RunSkip[] | undefined;
  if (pending.length || notChosen.length) {
    const waitingOnUs = pending.filter((e) => isWaitingOnUs(e));
    const waitingOnThem = pending.filter((e) => !isWaitingOnUs(e));
    const parts: string[] = [];
    if (notChosen.length) {
      parts.push(
        `${notChosen.map((e) => e.name).join(', ')} ` +
          `${notChosen.length === 1 ? 'is' : 'are'} on the roster and not among the people chosen for this run`
      );
    }
    if (waitingOnThem.length) {
      parts.push(
        `${waitingOnThem.map((e) => e.name).join(', ')} ` +
          `${waitingOnThem.length === 1 ? 'has' : 'have'} not set up yet`
      );
    }
    if (waitingOnUs.length) {
      parts.push(
        `${waitingOnUs.map((e) => e.name).join(', ')} ` +
          `${waitingOnUs.length === 1 ? 'is' : 'are'} waiting to be admitted by an admin`
      );
    }
    const named = parts.join('; ');

    // The default refuses: everything below exists so an admin can proceed deliberately, never by default.
    if (!skipPending) {
      throw new Error(
        `payroll cannot run without leaving somebody out: ${named}. ` +
          (pending.length && notChosen.length
            ? 'Admit the people waiting, or add the others to this run, and run again. '
            : pending.length
              ? 'Admit them and run again. '
              : 'Add them to this run and run again. ') +
          'Or confirm this run goes ahead without them. That needs their names, yours and a reason, ' +
          'so that a month from now the record says who this run did not pay and who decided that.'
      );
    }

    // Both directions are refused: an unnamed person is dropped unread, and a named person not left out
    // means the list that was read has moved since.
    const acknowledged = new Set(skipPending.employeeIds);
    const unnamed = [...pending, ...notChosen].filter((e) => !acknowledged.has(e.id));
    const wouldSkip = new Set([...pending, ...notChosen].map((e) => e.id));
    const notSkipped = skipPending.employeeIds.filter((id) => !wouldSkip.has(id));
    if (unnamed.length) {
      throw new Error(
        `this run would also leave out ${unnamed.map((e) => e.name).join(', ')}, ` +
          'who is not in what was confirmed. Nobody a run is drawn over is left out of it ' +
          'without being named, so read the list again and confirm the whole of it, or ' +
          'admit them.'
      );
    }
    if (notSkipped.length) {
      throw new Error(
        `${notSkipped.length === 1 ? 'one of the people' : 'some of the people'} confirmed as ` +
          'being left out is not being left out by this run, so the list that was read is not ' +
          `the list this run would act on: ${named}. Take the confirmation again against ` +
          'what this run actually skips.'
      );
    }

    // Which half each person is in is decided once, so the refusal and the record cannot disagree.
    leftOut = [
      ...pending.map((e): RunSkip => ({
        employeeId: e.id,
        name: e.name,
        waiting: waitingOnUs.some((u) => u.id === e.id) ? 'us' : 'them'
      })),
      ...notChosen.map((e): RunSkip => ({ employeeId: e.id, name: e.name, waiting: 'not chosen' }))
    ];
  }

  const roster = asked.filter((e) => e.status === 'active');
  if (roster.length === 0) {
    throw new Error(
      leftOut
        ? 'there is nobody left to pay: everybody this run was drawn over is still pending, so ' +
            'confirming that they are left out leaves the run empty. Admit somebody first.'
        : 'no active employees to pay'
    );
  }
  // Every payee's address is checked here as well as at the money, so a bad entry is refused before anything is drawn.
  for (const e of roster) {
    if (e.address) payrollPayee(e.name, e.address);
  }
  return { roster, ...(leftOut ? { leftOut } : {}) };
}

/** Refuses a run for a period that has already been raised, unless the new one is a confirmed repeat. */
export function refuseAPeriodAlreadyRaised(
  period: string,
  runs: readonly { readonly period: string; readonly status: string }[]
): void {
  if (!runs.some((r) => samePeriod(r.period, period) && r.status !== 'draft')) return;
  // It names what to do instead: a person retyping the month after an unanswered raise needs to raise that run again.
  throw new Error(
    `a run for ${period} already exists. If that is the run you meant and its raise failed, ` +
      'raise that run again unchanged rather than drawing this payroll up a second time: it ' +
      "keeps its people's payment secrets, so raising it again cannot pay anybody twice. If " +
      'some of the people on it were not reached, raise a retry on it for them.'
  );
}

/** The runs a round is live for, raised and not withdrawn or blocked on the chain, whatever the run's own record says (a raise can reach the chain and fail to file the run). */
export const runsWithALiveRound = <R extends { readonly id: string }>(
  runs: readonly R[],
  rounds: readonly PayrollRound[]
): R[] => {
  const live = rounds.filter(isLiveRound);
  return runs.filter((r) => live.some((x) => x.runId === r.id));
};

/** Refuses drawing up a run for a period a raise has already been attempted for, since a second round may pay the same people. */
export function refuseAPayrollThatMayBeOnChain(
  period: string,
  runs: readonly { readonly id: string; readonly period: string }[],
  rounds: readonly PayrollRound[]
): void {
  const live = rounds.filter(isLiveRound);
  const raised = runsWithALiveRound(runs, rounds).filter((r) => samePeriod(r.period, period));
  if (raised.length === 0) return;
  const seen = raised.some((r) => live.some((x) => x.runId === r.id && x.raisedAt));
  throw new Error(
    `a run for ${period} already exists and a round has been raised for it: ` +
      `${raised.map((r) => r.id).join(', ')}. ` +
      (seen
        ? 'The chain has been seen to hold that round. '
        : 'The chain has not been seen to hold it, which is not the same as it not being there: a ' +
          'raise can fail after the network already has it. ') +
      'A new run would open a second round for the same people. The chain refuses a second ' +
      `salary payment to the same roster entry for ${period}, but only after that round has ` +
      'collected approvals and a fee. Raise that run again unchanged instead. The chain is asked ' +
      'first, so it cannot open a second round. If some people on it are not paid by the time ' +
      'its window closes, raise a retry on it for them.'
  );
}

/**
 * What one person is paid on a run drawn for `period`: the salary line in force on its last day, for the whole month.
 * @throws for a period before any line takes effect.
 */
export const amountOnTheRun = (
  person: Pick<RosterEmployee, 'name' | 'baseAmount' | 'startDate' | 'pay'>,
  period: string
): bigint => {
  const line = payLineFor(person, period);
  if (line === null)
    throw new Error(
      `${person.name} has no salary in force by the end of ${canonicalPeriod(period)}, so this run cannot say what to pay them`
    );
  return line.amount;
};

/**
 * Every person on a run and their payslip, one per spec in order, each sealed to the key their roster entry carries.
 * @throws for a spec with no roster entry and no `mint`, or a roster employee with no key (an unclaimed vendor is paid with no payslip).
 */
export function peopleOnTheRun(input: {
  readonly runId: string;
  readonly period: string;
  readonly specs: readonly EmployeeSpec[];
  readonly roster?: readonly RunPayee[];
  readonly assets: AssetRegistry;
  readonly company: { readonly account: string | null; readonly label: CompanyLabel | null };
  readonly mint?: () => { readonly id: string; readonly publicKey: Hex; readonly secret: Hex };
}): {
  employees: Employee[];
  payslips: PayrollRun['payslips'];
  secrets: { employeeId: string; name: string; wrappingSecret: Hex }[];
} {
  const { runId, period, specs, roster, assets, company, mint } = input;
  const employees: Employee[] = [];
  const secrets: { employeeId: string; name: string; wrappingSecret: Hex }[] = [];
  const payslips: PayrollRun['payslips'] = [];
  specs.forEach((spec, i) => {
    if (typeof spec.amount !== 'bigint') {
      throw new Error(`amount for ${spec.name} must be a bigint in minor units`);
    }
    if (spec.amount <= 0n) throw new Error(`amount for ${spec.name} must be positive`);
    assets.require(spec.asset);

    // A roster person keeps one key across runs; only an ad hoc run mints one, returning the secret once.
    const existing = roster?.[i];
    // Read once: a second read of the roster entry could print one person's address on everyone's payslip.
    if (!existing && mint === undefined) {
      throw new Error(
        `${spec.name} is not on the company's roster, so this run cannot pay them: a run drawn here pays only the people the roster names.`
      );
    }
    const minted = existing ? null : mint!();
    const id = existing?.id ?? minted!.id;
    let publicKey: string | null;
    if (existing) {
      if (!existing.wrappingPublicKey && !VENDOR_ID.test(existing.id))
        throw new Error(`${existing.name} has no key yet`);
      publicKey = existing.wrappingPublicKey || null;
    } else {
      // An ad hoc payee has no handover to derive a key from, so its key is random and returned once.
      // Warning: closing this needs the payee to hand over a public key first.
      publicKey = minted!.publicKey;
      secrets.push({ employeeId: id, name: spec.name, wrappingSecret: minted!.secret });
    }

    // The payslip's copy of where they are paid, the only one the company can compare with the roster at the raise.
    const paidTo = paidToOf(spec, existing);
    // The address settles the form and so the leg; somebody with no address yet goes in the token's private form where it has one.
    const form: LedgerForm =
      existing?.address?.kind ??
      (ledgerFormOf(assets.require(spec.asset), 'shielded').of === 'token' ? 'shielded' : 'unshielded');
    const issuedBy = existing ? (existing.payslipKeyFrom ?? company.label) : null;
    const text =
      publicKey === null
        ? null
        : slipTextOf(
            {
              employeeId: id,
              name: spec.name,
              asset: spec.asset,
              amount: spec.amount,
              period,
              paidTo,
              issuedBy: issuedBy === null ? null : issuedBy.toLowerCase()
            },
            spec.name
          );
    employees.push({
      id,
      name: spec.name,
      wrappingPublicKey: publicKey as Hex | null,
      slip: publicKey === null ? null : payslips.length,
      asset: spec.asset,
      amount: spec.amount,
      form,
      ...(paidTo ? { paidTo } : {}),
      ...(text === null ? {} : { payslipDigest: payslipDigestOf(text) })
    });

    // Warning: the slip's address is no defence yet: the key that opens it arrives in the same handover as the address.
    // The company label is sealed inside only, so the ciphertext says nothing about whose slip it is.
    if (publicKey === null || text === null) return;
    const slipKey = newSymmetricKey();
    const slip = seal(text, slipKey);
    payslips.push({
      wrapped: wrapKey(slipKey, publicKey),
      slip,
      /* A stand-in until the payee's leg is raised; see `receiptsOf`. */
      receipt: sealReceipt(runId, publicKey, company.account, null, company.label)
    });
  });
  return { employees, payslips, secrets };
}

/**
 * Numbers the extras of a confirmed repeat: each named person is paid as one past the highest occurrence any run
 * for the month gave them, drafts included, so the account does not refuse the payment as a repeat.
 * @throws when there is no repeat or a named person is not on the run.
 */
export function withNumberedExtras(
  period: string,
  employees: readonly Employee[],
  repeated: RunRepeatRecord | undefined,
  named: readonly string[],
  earlierRuns: readonly PayrollRun[],
  nameOf: (id: string) => string | null
): RunRepeatRecord | undefined {
  if (named.length === 0) return repeated;
  if (!repeated) {
    throw new Error(
      `a numbered extra is a second payment for ${period}, and this run repeats no run for that ` +
        'month. Draw it as a repeat that names the runs for the month and says why, and name the ' +
        'people it pays again. No screen takes that confirmation yet.'
    );
  }
  const onRun = new Map(employees.map((e) => [e.id, e]));
  const strangers = [...new Set(named)].filter((id) => !onRun.has(id));
  if (strangers.length) {
    const who = strangers.map((id) => nameOf(id) ?? id);
    throw new Error(
      `${who.join(', ')} ${strangers.length === 1 ? 'is' : 'are'} named for a numbered extra ` +
        'and not on this run. Only somebody this run pays can be paid an extra by it.'
    );
  }
  const earlier = earlierRuns.filter((r) => samePeriod(r.period, period));
  const extra: Record<string, number> = {};
  for (const id of [...new Set(named)].sort()) {
    const used = earlier.filter((r) => r.employees.some((e) => e.id === id)).map((r) => r.repeats?.extra?.[id] ?? 0);
    extra[id] = (used.length ? Math.max(...used) : 0) + 1;
  }
  return { ...repeated, extra };
}

/** The run as drawn: people and payslips, a subtotal per asset, no leg raised, and its skip, repeat and list records. */
export const assembledRun = (input: {
  readonly runId: string;
  readonly accountId: string;
  readonly period: string;
  readonly employees: Employee[];
  readonly payslips: PayrollRun['payslips'];
  readonly skips?: RunSkips;
  readonly repeats?: RunRepeatRecord;
  readonly list?: RunList;
}): PayrollRun => ({
  id: input.runId,
  accountId: input.accountId,
  period: input.period,
  employees: input.employees,
  payslips: input.payslips,
  // A subtotal per asset, never one total: amounts in different assets do not add up.
  totals: subtotals(input.employees.map((e) => ({ asset: e.asset, amount: e.amount }))),
  proposalIds: {},
  status: 'draft',
  ...(input.skips ? { skips: input.skips } : {}),
  ...(input.repeats ? { repeats: input.repeats } : {}),
  ...(input.list ? { list: input.list } : {})
});
