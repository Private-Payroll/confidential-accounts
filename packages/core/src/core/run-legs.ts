/** A payroll run's legs, period, pay records and sealed form, read the same way by every device that raises or approves it. */
import type { PaymentFacts } from '../midnight/payout-tree.js';
import type { PayRecord } from '../midnight/run-keys.js';
import { kindOfRun } from './already-paid.js';
import {
  type AssetId,
  type AssetRegistry,
  assets as defaultAssets,
  type LedgerForm,
  ledgerTokenOf,
  symbolOf
} from './assets.js';
import { canonicalPeriod } from './calendar-days.js';
import type { Hex } from './crypto.js';
import { payrollPayee } from './movement.js';
import { NothingWasSent } from './nothing-was-sent.js';
import { payeeKeysRefusal } from './payee-keys.js';
import { openRecord, type RecordsKey, sealRecord } from './sealed-records.js';
import type { Employee, PayrollRun, RosterEmployee, RunLeg, RunList, RunPayout, SealedRun } from './types.js';

export { canonicalPeriod } from './calendar-days.js';

/**
 * A leg, written `<token>:<form>`: one token paid in one form. Each leg has its own tree and is approved on its own.
 */
export const runLegOf = (asset: AssetId, form: LedgerForm): RunLeg => `${asset}:${form}`;

/** Whether a value names a leg, as against naming only a token. */
export const isRunLeg = (value: string): value is RunLeg => /^[0-9a-f]{64}:(shielded|unshielded)$/.test(value);

/** The token a leg pays. */
export const assetOfLeg = (leg: RunLeg): AssetId => leg.slice(0, leg.indexOf(':'));

/** The form a leg pays in. */
export const formOfLeg = (leg: RunLeg): LedgerForm =>
  leg.slice(leg.indexOf(':') + 1) === 'unshielded' ? 'unshielded' : 'shielded';

/** What an answer about one leg carries: its token, its form and the leg itself. */
export const legFieldsOf = (leg: RunLeg): { asset: AssetId; form: LedgerForm; leg: RunLeg } => ({
  asset: assetOfLeg(leg),
  form: formOfLeg(leg),
  leg
});

/** A leg as a person reads it: the form and the token's symbol, never the token. */
export const legName = (leg: RunLeg, registry: AssetRegistry = defaultAssets): string =>
  `${formOfLeg(leg) === 'shielded' ? 'private' : 'public'} ${symbolOf(assetOfLeg(leg), registry)}`;

/** Which leg a caller means: a leg, or a token where the run pays it in one form only; nothing means the only leg. */
export type RunLegChoice = RunLeg | AssetId;

/** The leg a request names by its token, and its form where the token is paid both ways; a form alone is refused. */
export const legChoiceOf = (b: { asset?: string; form?: LedgerForm }): RunLegChoice | undefined => {
  if (b.form !== undefined && b.asset === undefined) {
    throw new Error('a form names a leg only beside the token it is a form of. Send the token as well.');
  }
  if (b.asset === undefined) return undefined;
  return b.form === undefined ? b.asset : runLegOf(b.asset, b.form);
};

/** The form a person on a run is paid in: their address's kind when the run was drawn. */
export const formOfEmployee = (e: Employee): LedgerForm => e.form ?? 'shielded';

export const legOfEmployee = (e: Employee): RunLeg => runLegOf(e.asset, formOfEmployee(e));

/** Every leg a run pays, sorted, so two reads of one run list them in one order. */
export const legsOfRun = (run: PayrollRun): RunLeg[] => [...new Set(run.employees.map(legOfEmployee))].sort();

export const legEmployees = (run: PayrollRun, leg: RunLeg): Employee[] =>
  run.employees.filter((e) => legOfEmployee(e) === leg);

/** The leg a payroll round written down here is for. */
export const legOfRound = (r: { asset: AssetId; form?: LedgerForm }): RunLeg => runLegOf(r.asset, r.form ?? 'shielded');

/**
 * Finds the leg a choice means among the legs given, or refuses and names them. Returns `null` when a choice was made
 * and it is none of the legs.
 */
export const chooseLeg = (
  legs: readonly RunLeg[],
  which: RunLegChoice | undefined,
  _what: string,
  registry: AssetRegistry
): RunLeg | null => {
  if (which === undefined) {
    if (legs.length === 1) return legs[0]!;
    const names = legs.map((l) => legName(l, registry));
    throw new Error(
      `This run has ${legs.length === 2 ? 'two' : legs.length} sets of payments: ` +
        `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}. ` +
        'Each is approved on its own. Choose which to send for approval.'
    );
  }
  if (isRunLeg(which)) return legs.includes(which) ? which : null;
  const ofToken = legs.filter((l) => assetOfLeg(l) === which);
  if (ofToken.length <= 1) return ofToken[0] ?? null;
  throw new Error(
    `This run pays ${symbolOf(which, registry)} both privately and publicly. Each is approved on its own. ` +
      'Say whether you mean the private or the public payments.'
  );
};

/**
 * What each person on one leg is paid for, in the leg's order, with their payslip's digest where they have one.
 * The nonce derived from it is what stops anybody being paid twice for one month, by this run or any other.
 */
export const payRecordsOf = (run: PayrollRun, people: Employee[]): PayRecord[] =>
  people.map((e) => ({
    person: e.id,
    month: canonicalPeriod(run.period),
    kind: kindOfRun(run),
    occurrence: run.repeats?.extra?.[e.id] ?? 0,
    ...(e.payslipDigest === undefined ? {} : { payslipDigest: e.payslipDigest })
  }));

/**
 * The id a leg's payee secrets are made from. If legs shared the run's id, the first person on each would get the same
 * blinding, and a payee could work out another's. Stored with the leg, so a new rule strands no run.
 */
export const runIdForLeg = (run: PayrollRun, leg: RunLeg): string => `${run.id}:${leg}`;

/**
 * The leg a payment view is about, chosen among the legs raised; `null` when none is. When two are raised the caller
 * must name one, because an answer about one would call the payroll complete while the other's payees are still owed.
 */
export const raisedLegOf = (
  run: PayrollRun,
  which: RunLegChoice | undefined,
  registry: AssetRegistry = defaultAssets
): RunLeg | null => {
  const raised = Object.keys(run.payout ?? {}).sort();
  if (raised.length === 0) return null;
  if (which === undefined && raised.length > 1) {
    throw new Error(
      `this run has payout material for ${raised.length} legs (${raised.map((l) => legName(l, registry)).join(', ')}) and a ` +
        'payment view is about one of them. Name which leg: each is its own approval round ' +
        'over its own set of payees, and an answer about one says nothing about the other.'
    );
  }
  return chooseLeg(raised, which, 'has payout material for', registry);
};

/** The leg of a run being acted on; a run paying in two cannot be guessed at, so the caller names which. */
export const legOf = (
  run: PayrollRun,
  which: RunLegChoice | undefined,
  registry: AssetRegistry = defaultAssets
): RunLeg => {
  const leg = chooseLeg(legsOfRun(run), which, 'pays', registry);
  if (leg === null) {
    throw new Error(
      `this run pays nobody in ${isRunLeg(which!) ? legName(which!, registry) : symbolOf(which!, registry)}`
    );
  }
  return leg;
};

/** Every proposal a run's legs record for their retries. */
export const retryProposalIdsOf = (payout: Record<RunLeg, RunPayout> | undefined): string[] =>
  Object.values(payout ?? {}).flatMap((p) =>
    (p.retries ?? []).map((r) => r.proposalId).filter((id): id is string => id !== undefined)
  );

/**
 * The proposals a run was raised as, for each leg and every retry, sorted. The list is made only from what is sealed
 * inside the run. The copy outside the seal is there to find the run by, never as a second account of its legs.
 */
export const proposalListOf = (secrets: Pick<RunSecrets, 'proposalIds' | 'payout'>): string[] =>
  [...Object.values(secrets.proposalIds ?? {}), ...retryProposalIdsOf(secrets.payout)].sort();

/**
 * A run sealed as it is kept. Its numbers are sealed under the company's viewing key; outside the seal are only the
 * fields that find it and the payslips, each sealed to its payee.
 */
export const sealedRunOf = (
  run: PayrollRun,
  viewingKey: Hex,
  keyEpoch: number
): Omit<SealedRun, 'wiring' | 'filedBy'> => {
  const {
    employees,
    totals,
    proposalIds,
    payout,
    skips,
    repeats,
    list,
    wiring: _wiring,
    ...operational
  } = run as PayrollRun & { wiring?: unknown };
  return {
    ...operational,
    // Outside so the run is found by its proposals; which asset each leg is in stays inside, hidden from the store.
    proposalIds: proposalListOf({ proposalIds, payout }),
    keyEpoch,
    sealed: sealRecord(
      'payroll',
      run.accountId,
      { employees, totals, proposalIds, payout, skips, repeats, list } satisfies RunSecrets,
      viewingKey
    )
  };
};

/** The numbers on a run and the list it pays, sealed. Everything else about it is operational. */
export type RunSecrets = Pick<
  PayrollRun,
  'employees' | 'totals' | 'proposalIds' | 'payout' | 'skips' | 'repeats' | 'list'
>;

/** The list a run pays, as sealed in it; one naming none pays the employees. */
export const listOfRun = (run: Pick<PayrollRun, 'list'>): RunList => run.list ?? 'employees';

/** The runs of `runs` that pay `list`. */
export const runsOfList = <R extends Pick<PayrollRun, 'list'>>(runs: readonly R[], list: RunList): R[] =>
  runs.filter((r) => listOfRun(r) === list);

/** The lists a run may pay. */
export const RUN_LISTS: readonly RunList[] = ['employees', 'vendors'];

/** Why a run is not opened: it names a list the company does not keep. */
export const NOT_A_LIST =
  "this run's record names a list of payees that is neither the employees nor the vendors, so which " +
  'runs its month already has cannot be said. Do not act on it';

/** Why a run is not opened: the proposals outside its seal are not the ones inside it. */
export const PROPOSALS_OUTSIDE_ARE_NOT_INSIDE =
  "this run's record lists other proposals outside its sealed numbers than " +
  'inside them, so which proposal raised which of its payments cannot be said. Do not act on it';

/**
 * A stored run opened with the viewing key. Refused when the proposals listed outside its seal, which the service
 * checked the raise against, differ from those inside, or when it names a list the company does not keep.
 */
export const openSealedRun = (r: SealedRun, viewingKey: RecordsKey): PayrollRun => {
  const {
    sealed,
    keyEpoch: _epoch,
    proposalIds: outside,
    filedBy: _filedBy,
    list: _listOutside,
    ...operational
  } = r as SealedRun & { list?: unknown };
  const secrets = openRecord<RunSecrets>('payroll', r.accountId, sealed, viewingKey);
  const inside = proposalListOf(secrets);
  const listed = [...(outside ?? [])].sort();
  if (listed.length !== inside.length || listed.some((id, i) => id !== inside[i]))
    throw new Error(PROPOSALS_OUTSIDE_ARE_NOT_INSIDE);
  if (secrets.list !== undefined && !RUN_LISTS.includes(secrets.list)) throw new Error(NOT_A_LIST);
  return { ...operational, ...secrets };
};

/**
 * What each person on a leg is paid: their roster address, the token in its form and the run's amount.
 * @throws by name for anybody off the roster, not active, with no address, a changed address or one of the other form.
 */
export const factsOfThePaid = (
  people: readonly Employee[],
  personOf: (id: string) => Pick<RosterEmployee, 'name' | 'status' | 'address'> | null | undefined,
  registry: AssetRegistry = defaultAssets
): PaymentFacts[] =>
  people.map((e) => {
    const person = personOf(e.id);
    if (!person) {
      throw new Error(
        `${e.name} is not on the roster, so there is no address to pay them at. ` +
          'An ad hoc run can seal a payslip to somebody, but it cannot send them money.'
      );
    }
    if (person.status !== 'active') {
      throw new Error(
        `${person.name} is ${person.status}, not active. Paying them now would settle ` +
          'into an address nobody has confirmed they can reach.'
      );
    }
    if (!person.address) {
      throw new Error(
        `${person.name} has no address. It has to come from their own device or wallet — ` +
          'there is nowhere for an operator to enter one for somebody else, on purpose.'
      );
    }
    const payee = payrollPayee(person.name, person.address);
    // The address paid must be the one on the payslip, or nothing is paid. This is checked only once the address is one
    // a payroll may pay.
    const keys = payeeKeysRefusal(person.address);
    if (keys !== null) throw new Error(`${person.name} is not paid: ${keys}. Nothing was raised and no fee was spent.`);
    if (e.paidTo !== undefined && e.paidTo.toLowerCase() !== person.address.bech32.toLowerCase()) {
      throw new Error(
        `${person.name}'s address on the roster has changed since this run was drawn, so it would ` +
          'pay an address their payslip does not name. Nothing was raised and no fee was spent. ' +
          `Check the change with ${person.name}, then draw the run again. If a round of this run was ` +
          'raised before, withdraw it first.'
      );
    }
    // The leg was chosen from the kind of their address when the run was drawn. An address of the other kind would now
    // belong on the other leg.
    if (payee.kind !== formOfEmployee(e)) {
      throw new NothingWasSent(
        `${person.name} is on this run to be paid ${formOfEmployee(e) === 'shielded' ? 'privately' : 'publicly'}, ` +
          `but their payment address is now a ${payee.kind === 'shielded' ? 'private' : 'public'} one. ` +
          `Nothing was sent for approval and no fee was spent. Create the run again so ${person.name} is paid the way their address allows.`
      );
    }
    return {
      payee,
      // The ledger's token in the payee's form: a vault pays out of the token a payment names.
      token: ledgerTokenOf(e.asset, payee.kind, registry),
      amount: e.amount
    };
  });
