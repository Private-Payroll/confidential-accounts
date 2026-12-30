/** An approved leg, or a retry raised on it, paid from the company's vault on a signer's device: private money by the run
 * planner's steps over the people still owed, public money person by person. */
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type Plan, planRun, type PlanStep } from 'vaults-core/midnight/payment-plan.js';
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import type { Note } from 'vaults-core/midnight/vault-notes.js';

import { PersonPaidAlready } from './line-paid-here.js';
import type { LegNamed } from './material-made-here.js';
import { legToPayHere, type PaymentsHereDeps } from './payments-made-here.js';
import { type ChargeDoors, chargeTheRunHere } from './run-charged-here.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';
import { refuseARunALeaverRaisedHere } from './seats-leaving-here.js';
import type { NoteOnTheWire } from './vault-builder.js';
import { vaultNotesHere } from './vault-notes-here.js';
import {
  keptStepEnded,
  mergeNotesInCompanyVault,
  NotesMovedUnderAStep,
  nothingStillOnItsWay,
  payPrivatelyFromCompanyVault
} from './vault-pay-privately-and-merge.js';
import { type PaymentInFlight, type PayoutDoors, wireOf } from './vault-payment-in-flight.js';
import { payPubliclyFromCompanyVault } from './vault-public-payout.js';
import { poolOf } from './vault-record-opened.js';

/** What paying a leg is done with: the doors every step out of the vault takes, and the run's charge. */
export interface LegDoors extends PayoutDoors {
  /** Where this device keeps a charge it sent until the chain shows it; a run from a policy vault is not paid without it. */
  readonly chargesInFlight?: ChargeDoors['chargesInFlight'];
  /** Whether this device can prove a merge of the vault's notes: when not, a plan with one is refused before the run is
   * charged. Absent, a merge is proved as any step is. */
  readonly mergesProvedHere?: () => Promise<boolean>;
}

/** The approved leg, as this device opens it from the company's records: a leg, or one retry raised on it. */
export interface LegHere {
  readonly records: CompanyRecordsHere;
  readonly accountId: string;
  readonly runId: string;
  readonly viewingKey: KeysHeld;
  readonly deps: PaymentsHereDeps;
  readonly which?: LegNamed;
  /** The proposal a retry on the leg was raised as; absent for the leg itself. */
  readonly retry?: string;
}

/** One step the leg sent, in the order sent. */
export type LegStepSent =
  /** The run charged to its vault's period, before anything was paid; `spentBefore` is what the period had been charged. */
  | { readonly kind: 'charge'; readonly spentBefore: bigint }
  | {
      readonly kind: 'merge';
      readonly spent: readonly Hex[];
      readonly kept: NoteOnTheWire;
      readonly transactionHash: string;
    }
  /** A person's payment; `by-what-it-left` when only the coin it left was found, which cannot say whose payment it was. */
  | {
      readonly kind: 'payment';
      readonly index: number;
      readonly transactionHash: string;
      readonly seenAs: 'its-own-transaction' | 'by-what-it-left';
    }
  | { readonly kind: 'public-payment'; readonly index: number };

/** What paying the leg did: who it paid now, whose payment was found only by what it left (the account's record says
 * whether they are paid), who was paid already, and every step it sent. */
export interface LegPaid {
  readonly paid: readonly number[];
  readonly sentNotNamed: readonly number[];
  readonly alreadyPaid: readonly number[];
  readonly steps: readonly LegStepSent[];
}

/** The leg cannot be paid from what the vault's record holds, and nothing more was sent. */
export class LegNotPayable extends Error {
  constructor(why: string) {
    super(`${why} Nothing more was sent.`);
    this.name = 'LegNotPayable';
  }
}

/** The leg stopped after some of its steps were sent: `done` is what was sent, `cause` the stop. Paying it again pays only
 * the people still owed. */
export class LegStopped extends Error {
  constructor(
    readonly done: LegPaid & { readonly payees: number },
    readonly cause: unknown
  ) {
    const sentTo = done.paid.length + done.sentNotNamed.length;
    super(
      `${messageOf(cause).replace(/\s*$/u, '')} Before this stop, ${sentTo} of the leg's ${done.payees} ` +
        `payment(s) were sent${done.alreadyPaid.length === 0 ? '' : ` and ${done.alreadyPaid.length} were already paid`}. Paying the ` +
        'leg again pays only the people still owed.',
      { cause }
    );
    this.name = 'LegStopped';
  }
}

/** Why a plan with a merge step is not started here: this wallet cannot yet prove the merge. */
const A_MERGE_IS_NOT_PROVED_HERE =
  "This leg's plan merges some of the vault's notes into one before it pays, and this wallet does not " +
  'yet hold the key a merge is proved with, so the run was not charged. Update the wallet and pay the run again.';

/** How many times a leg is planned again after the vault's notes moved under one of its steps, before it stops. */
const PLANS_AT_MOST = 3;

/** Why a plan with a batch step is not paid: no raise groups payees into batches yet. */
const A_BATCH_IS_NOT_PAID_YET = "This leg's plan has a batch step, and paying a batch is not built yet.";

/** One step of the plan, sent by its kind; a batch is refused by name, as no raise groups payees into batches. */
async function sendStep(
  doors: LegDoors,
  order: PrivatePaymentOrderOnTheWire,
  owed: readonly PrivatePaymentOnTheWire[],
  step: PlanStep,
  notes: readonly NoteOnTheWire[],
  beforeAPayment: () => Promise<void>
): Promise<{ readonly sent: LegStepSent; readonly kept: NoteOnTheWire | null }> {
  switch (step.kind) {
    case 'merge': {
      const r = await mergeNotesInCompanyVault(doors, { vault: order.vault, notes });
      return {
        sent: { kind: 'merge', spent: r.spent, kept: r.kept, transactionHash: r.transactionHash },
        kept: r.kept
      };
    }
    case 'payment': {
      await beforeAPayment();
      const payment = owed[step.unit]!;
      const r = await payPrivatelyFromCompanyVault(doors, { order, payment, notes });
      return {
        sent: { kind: 'payment', index: payment.index, transactionHash: r.transactionHash, seenAs: r.seenAs },
        kept: r.change
      };
    }
    case 'batch':
      throw new LegNotPayable(A_BATCH_IS_NOT_PAID_YET);
  }
}

/** Pays an approved leg, or a retry on it: each step in the plan's order, everyone the account records paid skipped, and
 * the run charged once, after the leg is known payable and before its first step. A stop after a send is a `LegStopped`. */
export async function payAnApprovedLeg(doors: LegDoors, leg: LegHere): Promise<LegPaid> {
  const done: LegProgress = { steps: [], paid: [], sentNotNamed: [], alreadyPaid: null, payees: 0 };
  try {
    return await legPaidStepByStep(doors, leg, done);
  } catch (e) {
    if (done.steps.length === 0 || e instanceof LegStopped) throw e;
    throw new LegStopped(
      {
        paid: [...done.paid],
        sentNotNamed: [...done.sentNotNamed],
        alreadyPaid: [...(done.alreadyPaid ?? [])],
        steps: [...done.steps],
        payees: done.payees
      },
      e
    );
  }
}

/** What the leg has sent so far, kept outside its loop so a stop can say it. */
interface LegProgress {
  readonly steps: LegStepSent[];
  readonly paid: number[];
  readonly sentNotNamed: number[];
  alreadyPaid: number[] | null;
  payees: number;
}

/** The step this browser still keeps on its way that this leg ends first: a payment to a person it still owes, or a merge. */
async function keptForThisLeg(
  doors: LegDoors,
  order: PrivatePaymentOrderOnTheWire,
  owed: readonly PrivatePaymentOnTheWire[]
): Promise<{ readonly kept: PaymentInFlight; readonly to: PrivatePaymentOnTheWire | null } | null> {
  const kept = await doors.inFlight.get(order.vault.toLowerCase() as Hex);
  if (kept === null) return null;
  if (kept.merge === true) return { kept, to: null };
  const { pays } = kept;
  if (pays === undefined || pays.proposal.toLowerCase() !== order.proposal.toLowerCase()) return null;
  const to = owed.find((p) => p.leaf.toLowerCase() === pays.leaf.toLowerCase());
  return to === undefined ? null : { kept, to };
}

/** The kept step sent on by its very bytes, or null when it was over already: the leg plans what is left either way. */
async function stepOnItsWayEnded(
  doors: LegDoors,
  order: PrivatePaymentOrderOnTheWire,
  { kept, to }: NonNullable<Awaited<ReturnType<typeof keptForThisLeg>>>,
  beforeAPayment: () => Promise<void>
): Promise<LegStepSent | null> {
  if (to !== null) await beforeAPayment();
  const r = await keptStepEnded(doors, order.vault.toLowerCase() as Hex, kept, order);
  if (r === null) return null;
  if (to !== null) return { kind: 'payment', index: to.index, transactionHash: r.transactionHash, seenAs: r.seenAs };
  const { change } = r;
  if (change === null) throw new LegNotPayable('A merge this browser sent earlier names no coin it kept.');
  return {
    kind: 'merge',
    spent: [kept.spent, ...(kept.further ?? [])].map((n) => n.nonce),
    kept: change,
    transactionHash: r.transactionHash
  };
}

/** The vault's notes as a plan takes them: one whose creating transaction is not recorded cannot be spent yet. */
const asPlanned = (notes: readonly Note[]) => notes.map((note) => ({ note, spendable: note.createdIn !== undefined }));

/** The leg planned over these notes of the vault, for the people still owed. */
const planOver = (
  notes: readonly { readonly note: Pick<Note, 'nonce' | 'token' | 'value'>; readonly spendable: boolean }[],
  owed: readonly PrivatePaymentOnTheWire[]
): Plan =>
  planRun({
    token: owed[0]!.token,
    notes: notes.map(({ note, spendable }) => ({ id: note.nonce, token: note.token, value: note.value, spendable })),
    units: owed.map((p) => ({
      kind: 'payment' as const,
      payees: [{ id: String(p.index), amount: BigInt(p.amount), nonce: p.nonce }]
    }))
  });

/**
 * For a leg the vault's notes do not cover: while a step this browser sent out of the vault is on its way, refuses naming
 * it, and never asks for a deposit unless the notes that step spent would not cover the leg either.
 */
async function shortOnlyOfWhatIsOnItsWay(
  doors: LegDoors,
  order: PrivatePaymentOrderOnTheWire,
  owed: readonly PrivatePaymentOnTheWire[],
  notes: readonly Note[]
): Promise<void> {
  const vault = order.vault.toLowerCase() as Hex;
  const kept = await doors.inFlight.get(vault);
  if (kept === null) return;
  const lower = (nonce: string): string => nonce.toLowerCase();
  const spent = [kept.spent, ...(kept.further ?? [])];
  const aside = new Set([...spent, ...(kept.change === null ? [] : [kept.change])].map((n) => lower(n.nonce)));
  const back = spent.map((n) => ({ note: { ...n, value: BigInt(n.value) }, spendable: true }));
  const whole = planOver([...asPlanned(notes.filter((n) => !aside.has(lower(n.nonce)))), ...back], owed);
  if (whole.ok === false) throw new LegNotPayable(whole.message);
  await nothingStillOnItsWay(doors, vault, order);
}

/** A public leg's people still owed, paid one by one; one found paid as their payment was about to be made is passed over. */
async function paidPersonByPerson(
  doors: LegDoors,
  order: PrivatePaymentOrderOnTheWire,
  owed: readonly PrivatePaymentOnTheWire[],
  beforeAPayment: () => Promise<void>,
  { paid, steps, alreadyPaid }: Record<'paid' | 'alreadyPaid', number[]> & { readonly steps: LegStepSent[] }
): Promise<void> {
  for (const payment of owed) {
    await beforeAPayment();
    try {
      await payPubliclyFromCompanyVault(doors, { order, payment });
    } catch (e) {
      if (!(e instanceof PersonPaidAlready)) throw e;
      alreadyPaid.push(payment.index);
      continue;
    }
    paid.push(payment.index);
    steps.push({ kind: 'public-payment', index: payment.index });
  }
}

async function legPaidStepByStep(doors: LegDoors, leg: LegHere, done: LegProgress): Promise<LegPaid> {
  const { steps, paid, sentNotNamed } = done;
  let alreadyPaid: number[] | null = null;
  let chargeSettled = false;
  let readAgain = false;
  /* People found paid as their payment was about to be made: by another device, or by the service it was given to. */
  const foundPaid = new Set<number>();
  /* Whether `e` says so, and the leg is planned again without that person: it may have counted on their payment's change. */
  const plannedAgainWithout = (e: unknown, owed: readonly PrivatePaymentOnTheWire[]): boolean => {
    const them = e instanceof PersonPaidAlready ? owed.find((p) => p.leaf === e.leaf) : undefined;
    if (them === undefined) return false;
    foundPaid.add(them.index);
    alreadyPaid = null;
    return true;
  };
  /* The run charged to its vault's period, when the vault is under a policy: once, just before the leg's first step. */
  const chargedFirst = async (toPay: Awaited<ReturnType<typeof legToPayHere>>): Promise<void> => {
    if (chargeSettled) return;
    const charged = await chargeTheRunHere(
      { ...doors, records: leg.records, accountId: leg.accountId, viewingKey: leg.viewingKey },
      toPay
    );
    chargeSettled = true;
    if (charged.state === 'charged') steps.push({ kind: 'charge', spentBefore: charged.spentBefore });
  };
  for (let plans = 1; ; plans += 1) {
    const toPay = await legToPayHere(
      leg.records,
      leg.accountId,
      leg.runId,
      leg.viewingKey,
      leg.deps,
      leg.which,
      leg.retry
    );
    const { order } = toPay;
    const beforeAPayment = () =>
      refuseARunALeaverRaisedHere(leg.records, leg.accountId, leg.viewingKey, toPay.proposalId);
    /* Nobody this loop has already sent a payment to is planned again, whatever the account's read says yet. */
    const sentTo = new Set([...paid, ...sentNotNamed]);
    const isPaid = (p: PrivatePaymentOnTheWire) => p.paid === true || foundPaid.has(p.index);
    alreadyPaid ??= order.payments.filter((p) => isPaid(p) && !sentTo.has(p.index)).map((p) => p.index);
    done.alreadyPaid = alreadyPaid;
    done.payees = order.payments.length;
    const owed = order.payments.filter((p) => !isPaid(p) && !sentTo.has(p.index));
    if (owed.length === 0) return { paid, sentNotNamed, alreadyPaid, steps };

    /* ---- public money spends no note: nothing to plan, so the run is charged before the first person is paid ---- */
    if (order.form === 'unshielded') {
      await chargedFirst(toPay);
      await paidPersonByPerson(doors, order, owed, beforeAPayment, { paid, steps, alreadyPaid });
      return { paid, sentNotNamed, alreadyPaid, steps };
    }

    /* ---- a step of this browser's still on its way is ended first, and the leg planned from what it left ---- */
    const onItsWay = await keptForThisLeg(doors, order, owed);
    if (onItsWay !== null) {
      await chargedFirst(toPay);
      try {
        const sent = await stepOnItsWayEnded(doors, order, onItsWay, beforeAPayment);
        /* One that was over may have paid its person: who is paid is worked out again, and asked before each payment. */
        if (sent === null) alreadyPaid = null;
        else steps.push(sent);
        if (sent?.kind === 'payment') (sent.seenAs === 'its-own-transaction' ? paid : sentNotNamed).push(sent.index);
      } catch (e) {
        if (plannedAgainWithout(e, owed)) plans -= 1;
        else if (!(e instanceof NotesMovedUnderAStep) || plans >= PLANS_AT_MOST) throw e;
      }
      continue;
    }

    /* ---- private money: planned once, over the vault's record and the people still owed ---- */
    /*
     * Every note the vault holds is brought into its record first, a deposit made from another signer's device among
     * them; the leg is planned only from the record as filed (`vaultNotesHere` says, and never throws, what it could not do).
     */
    await vaultNotesHere(doors, order.vault);
    const pool = await poolOf(doors).load(order.vault);
    const plan = planOver(asPlanned(pool.notes), owed);
    if (plan.ok === false) {
      if (readAgain) throw new LegNotPayable(plan.message);
      /* A step of this browser's took those notes, or has just landed: said as that, or who is owed read once more. */
      await shortOnlyOfWhatIsOnItsWay(doors, order, owed, pool.notes);
      readAgain = true;
      alreadyPaid = null;
      continue;
    }
    if (plan.steps.some((st) => st.kind === 'batch')) throw new LegNotPayable(A_BATCH_IS_NOT_PAID_YET);
    if (
      plan.steps.some((st) => st.kind === 'merge') &&
      doors.mergesProvedHere !== undefined &&
      !(await doors.mergesProvedHere())
    ) {
      throw new LegNotPayable(A_MERGE_IS_NOT_PROVED_HERE);
    }
    /* ---- the leg is payable as planned: the run charged to its period before the plan's first step is sent ---- */
    await chargedFirst(toPay);
    const held = new Map(pool.notes.map((n) => [n.nonce, wireOf(n)]));
    const made = new Map<number, NoteOnTheWire>();
    try {
      for (const [i, step] of plan.steps.entries()) {
        const notes = step.notes.map((ref) => {
          const note = ref.kind === 'held' ? held.get(ref.id as Hex) : made.get(ref.step);
          if (note === undefined)
            throw new LegNotPayable("A step of this leg's plan spends a coin no earlier step kept.");
          return note;
        });
        const { sent, kept } = await sendStep(doors, order, owed, step, notes, beforeAPayment);
        steps.push(sent);
        if (sent.kind === 'payment') (sent.seenAs === 'its-own-transaction' ? paid : sentNotNamed).push(sent.index);
        if (kept !== null) made.set(i, kept);
      }
      return { paid, sentNotNamed, alreadyPaid, steps };
    } catch (e) {
      /*
       * The notes moved before a step was sent, or another step spent a note one sent spends and landed first, so it
       * never can: plan again from the record as it is now, for the people still owed.
       */
      if (plannedAgainWithout(e, owed)) plans -= 1;
      else if (!(e instanceof NotesMovedUnderAStep) || plans >= PLANS_AT_MOST) throw e;
    }
  }
}
