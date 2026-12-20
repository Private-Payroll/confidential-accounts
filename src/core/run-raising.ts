/** The rules a payroll run's leg is raised under: pure checks over a run, the company's rounds and the chain, one copy for the device and the service. */
import type { PaymentFacts } from '../midnight/payout-tree.js';
import { type PayRecord, receiptSecretsAt, type RunIdentity } from '../midnight/run-keys.js';
import { alreadyPaying, kindOfRun, paidTwiceOnOneRun, type Payee, type RunPaying } from './already-paid.js';
import type { AssetId, AssetRegistry, LedgerForm } from './assets.js';
import { assets as defaultAssets } from './assets.js';
import { type Hex, HEX64 } from './crypto.js';
import { isLiveRound, untoldRetryRounds } from './retry-cover.js';
import { contentOf, samePeriod, sealReceipt } from './run-drawing.js';
import { assetOfLeg, legEmployees, legName, legOfRound, payRecordsOf, runIdForLeg } from './run-legs.js';
import type { Employee, PayrollRun, RunLeg } from './types.js';

/** A round of the company's, as far as raising a leg is concerned: its name, where it stands, and what it pays. */
export interface RoundOfARun {
  readonly id: string;
  readonly runId: string;
  readonly asset: AssetId;
  readonly form?: LedgerForm;
  readonly status: string;
  readonly retry?: readonly number[];
}

/** Where a person is paid now, or `null` when they have no address. */
export type AddressOf = (e: Employee) => string | null;

const canonical = (s: string): string => s.toLowerCase();

/**
 * Refuses raising a leg again while its proposal is anything but withdrawn, or while a retry on it can still pay some of its people.
 * @param self the proposal being judged when it is already written down, which the run pointing at is no reason to refuse.
 */
export function refuseALegThatIsProposed(
  run: PayrollRun,
  leg: RunLeg,
  rounds: readonly RoundOfARun[],
  registry: AssetRegistry = defaultAssets,
  self?: string
): void {
  const pointed = run.proposalIds[leg];
  if (!pointed) return;
  const standing = rounds.find((r) => r.id === pointed)?.status;
  if (pointed !== self && standing !== 'cancelled') {
    throw new Error(
      `the ${legName(leg, registry)} leg of this run is already proposed, as ${pointed}, which is ${standing ?? "not in the company's records"}. A leg is raised ` +
        'again only once that proposal is withdrawn - withdrawing asks the chain - and then as a new proposal.'
    );
  }
  const retries = rounds.filter(
    (r) => r.runId === run.id && legOfRound(r) === leg && r.retry !== undefined && isLiveRound(r)
  );
  if (retries.length > 0) {
    throw new Error(
      `the ${legName(leg, registry)} leg of run ${run.id} ${pointed === self ? 'was raised again' : 'was withdrawn'}, and a ` +
        `retry on it is still live (${retries.map((r) => r.id).join(', ')}). Raising the leg again would raise all of its ` +
        'people while that retry can still pay some of them. Withdraw the retry first - withdrawing asks the chain - ' +
        'and raise the leg again after.'
    );
  }
}

/**
 * The one round of this leg that may still be on the chain, if there is one.
 * @param self the proposal being judged when already written down; not counted.
 * @throws when more than one is.
 */
export function earlierRoundOfLeg(
  run: PayrollRun,
  leg: RunLeg,
  rounds: readonly RoundOfARun[],
  registry: AssetRegistry = defaultAssets,
  self?: string
): string | undefined {
  const live = rounds.filter(
    (r) => r.id !== self && r.runId === run.id && legOfRound(r) === leg && r.retry === undefined && isLiveRound(r)
  );
  if (live.length > 1) {
    throw new Error(
      `the ${legName(leg, registry)} leg of run ${run.id} is written down as ${live.length} rounds that may be on ` +
        `chain (${live.map((r) => r.id).join(', ')}), and a leg is raised as one. Cancel all but ` +
        'one of them (cancelling asks the chain first) before raising this leg again.'
    );
  }
  return live[0]?.id;
}

const paying = (run: PayrollRun, addressOf: AddressOf, at: 'now' | 'recorded'): RunPaying => ({
  id: run.id,
  month: run.period,
  kind: kindOfRun(run),
  people: run.employees.map((e): Payee => ({
    id: e.id,
    name: e.name,
    address: (at === 'recorded' ? e.paidTo : undefined) ?? addressOf(e)
  }))
});

/**
 * Refuses a second run for a month over the same people.
 * @param others the company's other runs; only those in `liveRunIds` count, and not one this run repeats or that repeats it.
 */
export function refuseRaisingOverAnotherRun(
  run: PayrollRun,
  others: readonly PayrollRun[],
  liveRunIds: ReadonlySet<string>,
  addressOf: AddressOf
): void {
  const content = contentOf(run.employees);
  const candidates = others
    .filter((r) => samePeriod(r.period, run.period) && r.id !== run.id && liveRunIds.has(r.id))
    .filter((r) => !(run.repeats?.of ?? []).includes(r.id) && !(r.repeats?.of ?? []).includes(run.id));
  const payingNow = new Set(
    alreadyPaying(
      paying(run, addressOf, 'now'),
      candidates.map((r) => paying(r, addressOf, 'recorded')),
      samePeriod
    ).map((c) => c.run.id)
  );
  const clashes = candidates.filter((r) => contentOf(r.employees) === content || payingNow.has(r.id));
  if (clashes.length === 0) return;
  const ids = clashes.map((r) => r.id).join(', ');
  throw new Error(
    `${clashes.length === 1 ? `run ${ids} has` : `runs ${ids} have`} already been raised for ` +
      `${run.period} to pay some of the same people. The chain refuses a second salary payment to ` +
      'the same roster entry for the same month, unless it is raised as a numbered extra, so ' +
      'whichever run pays first is paid and the other collects approvals and a fee for payments the ' +
      'chain will refuse; somebody on the roster twice can still be paid twice. Pay them from ' +
      'the run already raised: raise it again ' +
      'if its raise failed, or raise a retry on it for anybody it has not reached. A run that ' +
      `means to pay them a second time has to be drawn up with a confirmation naming run ${ids}. ` +
      'No screen takes that confirmation yet.'
  );
}

/** Refuses two of the leg's people paid at one address, which would pay that address twice for the month. */
export function refusePayingOnePayeeTwice(run: PayrollRun, leg: RunLeg, addressOf: AddressOf): void {
  const inLeg = new Set(legEmployees(run, leg).map((e) => e.id));
  const twice = paidTwiceOnOneRun(paying(run, addressOf, 'now').people).filter(
    ([a, b]) => inLeg.has(a.id) || inLeg.has(b.id)
  );
  if (twice.length === 0) return;
  const [a, b] = twice[0]!;
  throw new Error(
    `${a.name} and ${b.name} are both on this run and are paid at the same address, so this run ` +
      `would pay that address twice for ${run.period}. Nothing was raised and no fee was spent. ` +
      'If one of the two entries is a duplicate, mark it as a leaver on the roster and draw the run ' +
      'again.'
  );
}

/** What a leg's material is, as far as these checks read it. */
export interface LegMaterial {
  readonly run: { readonly root: Hex; readonly payees: bigint };
  readonly leaves: readonly Hex[];
  readonly facts: readonly PaymentFacts[];
  readonly identity: RunIdentity;
}

/** Refuses material that is not this leg's: its payee count, its root over its own leaves, its run identity and its company. */
export function refuseMaterialThatIsNotThisLeg(
  run: PayrollRun,
  leg: RunLeg,
  paid: readonly Employee[],
  material: LegMaterial,
  rootOf: (leaves: Hex[], facts: readonly PaymentFacts[], asset: string) => Hex,
  registry: AssetRegistry = defaultAssets
): void {
  if (material.run.payees !== BigInt(paid.length)) {
    throw new Error(
      `this run pays ${paid.length} people in the ${legName(leg, registry)} leg and the run material names ` +
        `${material.run.payees}. The payee count is bound into the payload the signers ` +
        'approve, so a run cannot be declared finished early or made never to finish. A ' +
        'count that disagrees with the roster would do one of the two.'
    );
  }
  if (material.run.payees !== BigInt(material.leaves.length)) {
    throw new Error(
      `this run material names ${material.run.payees} payees and carries ` +
        `${material.leaves.length} payout leaves. They are two views of one tree and a run ` +
        'whose leaves do not account for its own payees cannot be reported on.'
    );
  }
  if (rootOf([...material.leaves], material.facts, assetOfLeg(leg)) !== material.run.root) {
    throw new Error(
      "this run material's payout root is not the root over its own leaves, so the run the " +
        'signers would approve is not the run these payees are in. Every payment against it ' +
        'would be refused as a payee who is not in the approved run, on payday, after the ' +
        'signatures were collected and the fee was spent.'
    );
  }
  const legRunId = runIdForLeg(run, leg);
  if (material.identity.runId !== legRunId) {
    throw new Error(
      `this material was built for run ${material.identity.runId} and is being raised for ` +
        `${legRunId}. A run's payee secrets are derived from its identifier, so material ` +
        'from another run describes other people.'
    );
  }
  if (material.identity.accountId !== run.accountId) {
    throw new Error(
      `this material was built for account ${material.identity.accountId} and this run ` +
        `belongs to ${run.accountId}.`
    );
  }
}

/** Refuses a run whose root, vault or window no vault can pay: a wrong width, the account's own "no vault", or a window closed or inverted. */
export function refuseARunNoVaultCanPay(
  run: { readonly root: string; readonly vault: string; readonly opensAt: bigint; readonly closesAt: bigint },
  noVault: string,
  nowInSeconds: bigint
): void {
  if (!HEX64.test(run.root)) {
    throw new Error(
      `a run's payout root is 32 bytes as 64 lower-case hex characters; this one is ` +
        `${run.root.length} character(s). A root of the wrong width builds a proposal ` +
        'id no merkle path can ever satisfy, and nothing finds out until a vault tries to pay.'
    );
  }
  if (!HEX64.test(run.vault)) {
    throw new Error(
      `a vault address is 32 bytes as 64 lower-case hex characters; this one is ` +
        `${run.vault.length} character(s). The vault is folded into the run's identity, ` +
        'so one of the wrong width builds a round no vault can ever present.'
    );
  }
  if (run.vault === canonical(noVault)) {
    throw new Error(
      'a payroll run must name the vault that will pay it. Refused here rather than raised, ' +
        'approved and then presented at a vault that cannot recompute its id.'
    );
  }
  if (run.opensAt >= run.closesAt) {
    throw new Error(
      `this run's window opens at ${run.opensAt} and closes at ${run.closesAt}, so no payment could ever fall ` +
        'inside it. Raise it with a window that opens before it closes.'
    );
  }
  if (run.closesAt <= nowInSeconds) {
    throw new Error(
      `this run's window closed at ${run.closesAt} and it is now ${nowInSeconds}, so no ` +
        'payment could ever fall inside it — and a run whose window has opened can no longer ' +
        'be withdrawn, so raising it would leave a round that can be neither paid nor ' +
        'cancelled. Raise it with a window that ends in the future.'
    );
  }
}

const unaccountedParts = (found: { rounds: readonly string[]; payments: number }): string =>
  [
    ...(found.rounds.length
      ? [`${found.rounds.length} open ${found.rounds.length === 1 ? 'round' : 'rounds'} (${found.rounds.join(', ')})`]
      : []),
    ...(found.payments
      ? [
          `${found.payments} unexplained payment ${found.payments === 1 ? 'entry' : 'entries'} (every payment leaves two)`
        ]
      : [])
  ].join(' and ');

/** The refusal of a raise from a device while the chain holds rounds or payments the company's records cannot account for. */
export const unaccountedRefusalHere = (
  period: string,
  found: { rounds: readonly string[]; payments: number; cannotSay: boolean }
): string =>
  `The chain holds ${unaccountedParts(found)} that this company's records cannot account for` +
  (found.cannotSay
    ? ', and it could not say which payments these records know about, so none is counted as known'
    : '') +
  `. They may be ${period}'s pay for the people on this run, and the chain refuses a second salary payment to the same ` +
  "person for the same month. A run drawn on a device names only the runs the company's records hold, so it cannot be " +
  "confirmed as repeating these. Whoever keeps the company's records has to restore the copy that holds them before a " +
  'run is raised.';

/** The leg being raised now, for the receipts: what the payslip of each of its people is to name. */
interface LegBeingRaised {
  readonly leg: RunLeg;
  readonly leaves: readonly Hex[];
  readonly closesAt: bigint;
  readonly company: string | null;
  readonly identity: RunIdentity;
  readonly records: readonly PayRecord[];
}

/** Why a run whose sealed people and payslips do not pair one to one gets no receipts. */
const SLIPS_ARE_NOT_ITS_PEOPLE =
  "this run's payslips are not one to each person its sealed record says has one, so no " +
  'receipt can be sealed to the right person. Nothing was raised. Draw the run again';

/** The pay key of a chain epoch, or a refusal: a receipt under a guessed key names a payment the chain never makes. */
const payKeyFor = (payKeys: ReadonlyMap<number, Hex>, epoch: number): Hex => {
  const key = payKeys.get(epoch);
  if (key === undefined)
    throw new Error("this device does not hold the company's pay key this payment is under, so no receipt was sealed");
  return key;
};

/**
 * Each payslip's receipt, sealed to the key in the person's own entry: the nonce and blinding (before the payslip's
 * digest, which its payee folds in) of the newest raised attempt to pay them and until when they may be paid.
 * @param payKeys each chain epoch's pay key this device holds.
 * @throws when the run's entries and slips do not pair one to one, or a raised payment's epoch has no key here.
 */
export function receiptsOf(
  run: PayrollRun,
  payKeys: ReadonlyMap<number, Hex>,
  raising: LegBeingRaised | undefined,
  now: { readonly company: string | null; readonly label: string | null }
): PayrollRun['payslips'] {
  const paidAt = new Map<string, { nonce: Hex; blinding: Hex; company: string | null; until: bigint }>();
  const legs = new Set<RunLeg>([...(raising ? [raising.leg] : []), ...(Object.keys(run.payout ?? {}) as RunLeg[])]);
  for (const leg of legs) {
    const recorded = run.payout?.[leg];
    const mine = raising?.leg === leg;
    const leaves = mine ? raising.leaves : recorded?.leaves;
    const company = mine ? raising.company : recorded?.company;
    const closesAt = mine ? raising.closesAt : recorded?.closesAt;
    const identity: RunIdentity | undefined = mine
      ? raising.identity
      : recorded && { accountId: run.accountId, runId: recorded.runId, payKeyEpoch: recorded.payKeyEpoch };
    if (!leaves || leaves.length === 0 || company === undefined || closesAt === undefined || identity === undefined)
      continue;
    const records = mine ? raising.records : (recorded?.records ?? payRecordsOf(run, legEmployees(run, leg)));
    if (records.length !== leaves.length) continue;
    const pay = { key: payKeyFor(payKeys, identity.payKeyEpoch), records: [...records] };
    const secrets = receiptSecretsAt(
      identity,
      pay,
      records.map((_, i) => i)
    );
    const retries = (recorded?.retries ?? []).filter((r) => r.proposalId !== undefined);
    legEmployees(run, leg).forEach((e, i) => {
      if (leaves[i] === undefined || secrets[i] === undefined) return;
      const ofThem = retries.filter((r) => r.originalIndices.includes(i));
      const newest = ofThem[ofThem.length - 1];
      const at =
        newest === undefined || newest.payKeyEpoch === identity.payKeyEpoch
          ? secrets[i]
          : receiptSecretsAt(
              { ...identity, payKeyEpoch: newest.payKeyEpoch },
              { key: payKeyFor(payKeys, newest.payKeyEpoch), records: [...records] },
              [i]
            )[0]!;
      const until = ofThem.reduce((latest, r) => (r.closesAt > latest ? r.closesAt : latest), closesAt);
      paidAt.set(e.id, { nonce: at.nonce, blinding: at.blinding, company, until });
    });
  }
  const out = [...run.payslips];
  const taken = new Set<number>();
  for (const e of run.employees) {
    if (e.slip === undefined || e.slip === null) continue;
    const p = run.payslips[e.slip];
    if (!Number.isInteger(e.slip) || p === undefined || taken.has(e.slip) || !e.wrappingPublicKey)
      throw new Error(SLIPS_ARE_NOT_ITS_PEOPLE);
    taken.add(e.slip);
    const paid = paidAt.get(e.id);
    out[e.slip] = {
      ...p,
      receipt:
        paid === undefined
          ? sealReceipt(run.id, e.wrappingPublicKey, now.company, null, now.label)
          : sealReceipt(
              run.id,
              e.wrappingPublicKey,
              paid.company,
              { nonce: paid.nonce, blinding: paid.blinding, until: paid.until },
              now.label
            )
    };
  }
  if (taken.size !== run.payslips.length) throw new Error(SLIPS_ARE_NOT_ITS_PEOPLE);
  return out;
}

/** Refuses a retry that names nobody on the leg, or anybody twice, by their position in the leg as raised. */
export function refuseARetryOfNobody(
  run: PayrollRun,
  leg: RunLeg,
  leaves: number,
  indices: readonly number[],
  registry: AssetRegistry = defaultAssets
): void {
  if (indices.length === 0) throw new Error('a retry pays at least one person, and this one names nobody');
  const seen = new Set<number>();
  for (const i of indices) {
    if (!Number.isInteger(i) || i < 0 || i >= leaves) {
      throw new Error(
        `the ${legName(leg, registry)} leg of run ${run.id} pays ${leaves} people; there is no ` +
          `person ${i} on it to retry`
      );
    }
    if (seen.has(i)) throw new Error(`person ${i} is named twice on this retry`);
    seen.add(i);
  }
}

/** What a retry's material is, as far as these checks read it. */
export interface RetryMaterialRead {
  readonly run: { readonly root: Hex; readonly payees: bigint };
  readonly leaves: readonly Hex[];
  readonly identity: RunIdentity;
}

/**
 * Refuses retry material that is not a tree of only the people named under the leg's identity, at the leaves the leg
 * gave them when under the leg's pay key, and never under a pay key older than the leg's.
 */
export function refuseRetryMaterialThatIsNotItsPeople(
  run: PayrollRun,
  leg: RunLeg,
  indices: readonly number[],
  material: RetryMaterialRead,
  rootOf: (leaves: Hex[], facts: readonly PaymentFacts[], asset: string) => Hex
): void {
  const recorded = run.payout?.[leg];
  if (recorded === undefined) throw new Error(`the leg of run ${run.id} this retry names has not been raised`);
  if (
    material.identity.accountId !== run.accountId ||
    material.identity.runId !== recorded.runId ||
    material.identity.payKeyEpoch < recorded.payKeyEpoch
  ) {
    throw new Error(
      'This retry was drawn for a different account, run or pay key than the payment it retries. ' +
        `Nothing was raised. Prepare the retry again from run ${run.id} and send it.`
    );
  }
  if (
    material.leaves.length !== indices.length ||
    (material.identity.payKeyEpoch === recorded.payKeyEpoch &&
      material.leaves.some((leaf, at) => leaf !== recorded.leaves[indices[at]!]))
  ) {
    throw new Error(
      "this retry's leaves are not the leaves the leg already holds for the people it names. " +
        'The leaf is the payment - the same leaf is refused a second time and a different one is ' +
        'not - so a retry over different leaves would pay those people again.'
    );
  }
  if (material.run.payees !== BigInt(indices.length)) {
    throw new Error(
      `a retry is raised over a tree of only the people it names, ${indices.length} here, and ` +
        `this retry's material binds ${material.run.payees}. The count is part of what the signers approve.`
    );
  }
  if (
    rootOf(
      [...material.leaves],
      indices.map((i) => recorded.facts[i]!),
      assetOfLeg(leg)
    ) !== material.run.root
  ) {
    throw new Error(
      "this retry's payout root is not the root over the leaves of the people it names, so what the signers " +
        'would approve is not the proposal these people are in. Every payment against it would be ' +
        'refused, after the signatures were collected and the fee was spent.'
    );
  }
}

/** A proposal of the company's, as a retry's checks read where it stands. */
export interface ProposalStandingRead {
  readonly status: string;
  readonly raisedAt?: string;
  readonly txRef?: string;
}

/**
 * Refuses a round paying somebody the run records a decision not to pay.
 * @param indices positions on the leg.
 * @param notToPay the roster entries the run's own record of decisions says not to pay.
 */
export function refusePeopleDecidedNotToPay(
  run: PayrollRun,
  leg: RunLeg,
  indices: readonly number[],
  notToPay: ReadonlySet<string>
): void {
  const onTheLeg = legEmployees(run, leg);
  const marked = indices.filter((i) => onTheLeg[i] !== undefined && notToPay.has(onTheLeg[i]!.id));
  if (marked.length === 0) return;
  const people = `#${[...marked]
    .sort((a, b) => a - b)
    .map((i) => i + 1)
    .join(', #')}`;
  throw new Error(
    `${people} ${marked.length === 1 ? 'is' : 'are'} marked on run ${run.id} as not to be paid, by a decision on record. A retry ` +
      'pays only people the run meant to pay, so none was raised. Nothing was written down.'
  );
}

const stopped = (p: ProposalStandingRead): boolean => p.status === 'cancelled' || p.status === 'blocked';
const peopleNamed = (xs: readonly number[]): string =>
  `#${[...xs]
    .sort((a, b) => a - b)
    .map((i) => i + 1)
    .join(', #')}`;
const isAre = (xs: readonly number[]): string => (xs.length === 1 ? 'is' : 'are');
const whenUtc = (s: bigint): string => `${new Date(Number(s) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const neverRaised = (run: PayrollRun, leg: RunLeg, registry: AssetRegistry): string =>
  `the ${legName(leg, registry)} leg of run ${run.id} has not been raised, so there is nobody on it to retry: a retry pays ` +
  'people an approved round did not reach, and this leg has no round yet. Raise the leg first';

// Every retry refusal reads the leg's record through this, so each stands on its own whatever ran before it.
const raisedLegToRetry = (run: PayrollRun, leg: RunLeg, registry: AssetRegistry) => {
  const recorded = run.payout?.[leg];
  if (recorded === undefined) throw new Error(neverRaised(run, leg, registry));
  return recorded;
};

/** Refuses a retry of a leg whose round was never seen on the chain: that round has reached nobody to retry. */
export function refuseARetryOfALegNeverOnChain(
  run: PayrollRun,
  leg: RunLeg,
  legRound: ProposalStandingRead | undefined,
  registry: AssetRegistry = defaultAssets
): void {
  raisedLegToRetry(run, leg, registry);
  if (legRound === undefined) throw new Error(neverRaised(run, leg, registry));
  if (!legRound.raisedAt) {
    throw new Error(
      `the ${legName(leg, registry)} leg of run ${run.id} ${
        legRound.status === 'blocked'
          ? "was stopped by this company's own policy"
          : 'has no round the chain has been seen to hold'
      }, so there is no round on it to retry. A retry is judged against ` +
        'the same rules as any round, and splitting a payroll that never reached the chain into smaller ones is not a way ' +
        'round them'
    );
  }
}

/** Refuses a retry while the leg's own round can still pay everybody on it: until it is stopped or its window closes. */
export function refuseARetryWhileItsLegCanPay(
  run: PayrollRun,
  leg: RunLeg,
  legRound: ProposalStandingRead,
  nowInSeconds: bigint,
  registry: AssetRegistry = defaultAssets
): void {
  const recorded = raisedLegToRetry(run, leg, registry);
  if (!stopped(legRound) && nowInSeconds < recorded.closesAt) {
    throw new Error(
      `the ${legName(leg, registry)} leg of run ${run.id} can still pay everybody on it until ${whenUtc(recorded.closesAt)}, when its ` +
        'window closes. A retry now would be a second round over the same people. Retry whoever it has not paid ' +
        'once its window has closed. Nothing was written down.'
    );
  }
}

/**
 * Refuses a retry naming anybody on another retry that can still pay them, or that was written down or sent and not yet seen.
 */
export function refuseARetryOverAnotherRetry(input: {
  readonly run: PayrollRun;
  readonly leg: RunLeg;
  readonly indices: readonly number[];
  readonly standingOf: (proposalId: string) => ProposalStandingRead;
  readonly legRounds: readonly (RoundOfARun & { readonly raisedAt?: string })[];
  readonly again: string | undefined;
  readonly nowInSeconds: bigint;
  readonly registry?: AssetRegistry;
  readonly self?: string;
}): void {
  const { run, leg, indices, nowInSeconds } = input;
  const registry = input.registry ?? defaultAssets;
  const recorded = raisedLegToRetry(run, leg, registry);
  const named = new Set(indices);
  for (const r of recorded.retries ?? []) {
    if (r.proposalId === undefined || r.proposalId === input.self || nowInSeconds >= r.closesAt) continue;
    const round = input.standingOf(r.proposalId);
    if (stopped(round)) continue;
    const shared = r.originalIndices.filter((i) => named.has(i));
    if (shared.length === 0) continue;
    const until = whenUtc(r.closesAt);
    throw new Error(
      `${peopleNamed(shared)} ${isAre(shared)} already on retry ${r.proposalId} of the ${legName(leg, registry)} leg of run ${run.id}, ` +
        (round.raisedAt
          ? `which can still pay them until ${until}. Retry them once its window has closed.`
          : round.txRef
            ? `which was sent from a device and is not yet seen on chain. Send it again by retrying exactly ` +
              `${peopleNamed(r.originalIndices)} with its window and vault, or retry them once its window closes at ${until}.`
            : `which is written down and has not been sent. Send it by retrying exactly ${peopleNamed(r.originalIndices)} ` +
              `with its window and vault, or retry them once its window closes at ${until}.`) +
        ' Nothing was written down.'
    );
  }
  const legRounds = input.legRounds.filter((r) => r.runId === run.id && legOfRound(r) === leg);
  for (const { round: r, people: onIt, closesAt } of untoldRetryRounds(
    recorded.retries ?? [],
    legRounds,
    nowInSeconds,
    input.again
  )) {
    const shared = onIt.filter((i) => named.has(i));
    if (shared.length === 0) continue;
    throw new Error(
      `${peopleNamed(shared)} ${isAre(shared)} on retry ${r.id} of the ${legName(leg, registry)} leg of run ${run.id}, whose raise did not ` +
        'answer and which may be on chain. Retry exactly ' +
        `${peopleNamed(onIt)} again with its window and vault to send it as itself` +
        (closesAt !== undefined ? `, or retry them once its window closes at ${whenUtc(closesAt)}.` : '.') +
        ' Nothing was written down.'
    );
  }
}
