/* A private payment out of a company's vault, and a merge of its notes, built on a signer's own device. A payment may be
 * proved at the server the company chose, which is then given the vault's secret and the notes spent. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { STEP_LIMITS } from 'vaults-core/midnight/payment-plan.js';
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import { PaymentJournalInStore } from 'vaults-core/midnight/vault-journal.js';
import type { Note } from 'vaults-core/midnight/vault-notes.js';
import { type SealedNotePool } from 'vaults-core/midnight/vault-pool.js';

import { handedOver, ONLY_BY_ITS_IDENTIFIERS, RECORDED_ALREADY, refusedBeforeSending } from './hand-over.js';
import { lineHere, PersonPaidAlready, refuseWhenPaid } from './line-paid-here.js';
import { refuseUnlessPayableNow } from './payment-payable-now.js';
import { madeAgainHere, PROVED_HERE, sentHere } from './payment-proved-where-chosen.js';
import type { EventOnTheWire, NoteOnTheWire } from './vault-builder.js';
import type { VaultChainView } from './vault-doors.js';
import { fundableOrThrow } from './vault-fundable-here.js';
import { vaultNotesHere } from './vault-notes-here.js';
import {
  type PaidByAPayment,
  type PaymentInFlight,
  paymentLandsBy,
  PaymentStillInFlight,
  type PayoutDoors,
  type StepOnItsWay,
  wireOf
} from './vault-payment-in-flight.js';
import { settlePaymentInFlight } from './vault-payment-settled.js';
import { chainAtOneBlockHere } from './vault-read-here.js';
import { poolOf } from './vault-record-opened.js';
import { theSecretToSpend } from './vault-secret-to-spend.js';
import { A_MERGE, A_PAYMENT, NotesMovedUnderAStep } from './vault-step-out-refused.js';
import { eventsHere, heldOfANote, isNamed, sendAStepOut } from './vault-step-out-sent.js';
import { lowerOf } from './vault-step-reads.js';
import type { PayoutChainOnTheWire } from './vault-worker-client.js';

/** What a press asks for: one person's payment in one proposal, or a merge of these notes. */
type Pressed = PaidByAPayment | { readonly merges: readonly NoteOnTheWire[] };

const sameNotes = (a: readonly { readonly nonce: string }[], b: readonly { readonly nonce: string }[]): boolean =>
  a.length === b.length && a.every((n) => b.some((m) => lowerOf(m.nonce) === lowerOf(n.nonce)));

/** Whether a kept step is the one pressed: the same person in the same proposal, or a merge of the same notes. */
const isTheOnePressed = (kept: PaymentInFlight, pressed: Pressed): boolean =>
  'merges' in pressed
    ? kept.merge === true && sameNotes([kept.spent, ...(kept.further ?? [])], pressed.merges)
    : kept.merge !== true &&
      kept.pays !== undefined &&
      lowerOf(kept.pays.proposal) === lowerOf(pressed.proposal) &&
      lowerOf(kept.pays.leaf) === lowerOf(pressed.leaf);

/** What a kept step is called when it stands in the way of another. */
const calledOf = (kept: PaymentInFlight, order?: PrivatePaymentOrderOnTheWire): string => {
  if (kept.merge === true) return "a merge of this vault's notes sent earlier from this browser";
  const { pays } = kept;
  if (pays === undefined) return 'an earlier payment out of this vault from this browser';
  if (order === undefined || lowerOf(order.proposal) !== lowerOf(pays.proposal))
    return 'a payment of another approved proposal, sent earlier out of this vault from this browser,';
  const place = order.payments.findIndex((p) => lowerOf(p.leaf) === lowerOf(pays.leaf));
  return `the payment to person ${place + 1} of the ${order.payments.length} this proposal pays, sent earlier from this browser,`;
};

/**
 * Settles an earlier step from this browser by what the chain shows. Returns that step when it is the one pressed and
 * may be sent again; when it is another that may still land, throws a refusal that names it.
 */
async function earlierStepSettled(
  doors: PayoutDoors,
  vault: Hex,
  pressed: Pressed,
  order?: PrivatePaymentOrderOnTheWire
): Promise<StepOnItsWay | undefined> {
  try {
    await settlePaymentInFlight(doors, vault);
    return undefined;
  } catch (e) {
    if (!(e instanceof PaymentStillInFlight) || e.mayGoAgain === undefined) throw e;
    const { step } = e.mayGoAgain;
    if (isNamed(step) && isTheOnePressed(step, pressed)) return e.mayGoAgain;
    throw new PaymentStillInFlight(vault, e.until, undefined, { named: calledOf(step, order) });
  }
}

/** The vault opened for a step: the kept step to send again, or its pool as the records hold it once nothing is on its way. */
type OpenedForAStep =
  | { readonly again: StepOnItsWay; readonly view: VaultChainView }
  | {
      readonly again?: undefined;
      readonly view: VaultChainView;
      readonly pool: Awaited<ReturnType<SealedNotePool['load']>>;
    };

/* The vault as this device reads it for a step out of it: pinned and fundable as the chain shows it, or refused. */
async function vaultThatPaysOut(doors: PayoutDoors, vault: Hex): Promise<VaultChainView> {
  doors.progress?.('opening the pool');
  const answer = await fundableOrThrow(doors, vault);
  if (answer.of === 'not-on-chain') {
    throw refusedBeforeSending(
      new Error(
        'the chain, as this device read it, does not show this vault, so its record is not opened here and ' +
          `nothing is paid out of it. Nothing was sent. Reason: ${answer.why}`
      )
    );
  }
  /* Whether money may go out now is asked before anything else, so no line is written and no proof spent on a
   * payment that could not be sent. */
  if (answer.of !== 'fundable') {
    throw new Error(
      'No payment can be made out of this vault yet, so none was prepared or recorded. Nothing was ' +
        `sent. Reason: ${answer.why}`
    );
  }
  return answer.view;
}

/* The vault opened for a step: any earlier step from this browser settled or taken up, every note brought into its
 * record, and its pool as the records then hold it. */
async function openedForAStepOut(
  doors: PayoutDoors,
  vault: Hex,
  pressed: Pressed,
  order?: PrivatePaymentOrderOnTheWire
): Promise<OpenedForAStep> {
  const view = await vaultThatPaysOut(doors, vault);
  /* An earlier step from this browser is settled first: while it can still land, the record does not say which
   * notes are left, so none is chosen. */
  const again = await earlierStepSettled(doors, vault, pressed, order);
  if (again !== undefined) return { again, view };
  /*
   * Then every note the vault holds is added to its record. This may fail without stopping the step: the step is
   * planned only from the record as filed.
   */
  await vaultNotesHere(doors, vault, view);
  const pool = await poolOf(doors).load(vault);
  return { view, pool };
}

/* The notes a step names, exactly as this vault's record holds them in the order named, or a refusal: nothing is
 * spent on a caller's word, and nothing chosen in its place. */
function exactlyTheNotesNamed(
  pool: { readonly notes: readonly Note[] },
  named: readonly NoteOnTheWire[],
  what: string
): NoteOnTheWire[] {
  if (new Set(named.map((n) => lowerOf(n.nonce))).size !== named.length) {
    throw refusedBeforeSending(new Error(`${what} names one note twice, and a note is spent once. Nothing was sent.`));
  }
  return named.map((n) => {
    const held = pool.notes.find((x) => lowerOf(x.nonce) === lowerOf(n.nonce));
    if (held === undefined || lowerOf(held.token) !== lowerOf(n.token) || held.value.toString() !== n.value) {
      throw refusedBeforeSending(
        new NotesMovedUnderAStep(
          `${what} names a note this vault's record does not hold as named, so nothing was built: the record ` +
            'has moved since the step was planned. Plan it again from the record as it is now. Nothing was sent.'
        )
      );
    }
    return wireOf(held);
  });
}

/** Both contracts as one block has them, and the account they were read for. */
type OneBlock = PayoutChainOnTheWire & { readonly account: Hex };

/*
 * What a step is built from, read at the person's own indexer: its notes with the events that created them, the vault
 * and the account at one block, and the vault's secret. Nothing is written down yet.
 */
async function readyToSpend(
  doors: PayoutDoors,
  vault: Hex,
  view: VaultChainView,
  notes: readonly NoteOnTheWire[],
  what: string,
  at?: OneBlock
): Promise<{
  readonly withEvents: readonly { readonly note: NoteOnTheWire; readonly events: EventOnTheWire[] }[];
  readonly chain: OneBlock;
  readonly secret: string;
}> {
  if (notes.some((n) => n.createdIn === undefined)) {
    throw refusedBeforeSending(
      new Error(
        `a note of this vault's that ${what} would spend does not record which transaction created it, so ` +
          "its place in the chain cannot be read and it cannot be spent yet. It is still the vault's. Nothing was sent."
      )
    );
  }
  /* A note the chain no longer holds is not spent again: a step that spent it landed unrecorded here, and stopping
   * before anything is written down says which case it is. */
  const onChainNow = new Set((view.notes ?? []).map((n) => n.toLowerCase()));
  for (const n of notes) {
    if (!onChainNow.has(await heldOfANote(doors, vault, n))) {
      throw refusedBeforeSending(
        new NotesMovedUnderAStep(
          `the chain no longer holds a note this vault's record would spend for ${what}: a step ` +
            'that spent it has landed that this record does not show yet. Nothing was sent. If another signer is paying ' +
            `from this vault right now, try again in a minute. Otherwise ${what}, and any other that would ` +
            "spend that note, waits until the vault's record is rebuilt from the company's records."
        )
      );
    }
  }

  doors.progress?.('reading the chain');
  const withEvents: { note: NoteOnTheWire; events: EventOnTheWire[] }[] = [];
  for (const n of notes) withEvents.push({ note: n, events: await eventsHere(doors, vault, n.createdIn!) });
  const chain = at ?? (await chainAtOneBlockHere(doors, vault));

  /* The vault's secret, opened here before anything is written down: the vault refuses a coin made with any other,
   * and nothing is filed on the way. */
  const secret = await theSecretToSpend(doors, vault, view.state!);
  return { withEvents, chain, secret };
}

/*
 * Writes the step down. On this device that is once it is built and checked; for a proving service it is before the
 * service is asked, since the service could send it. This must always stay before the send.
 */
async function writtenDown(
  doors: PayoutDoors,
  vault: Hex,
  notes: readonly NoteOnTheWire[],
  step: 'payment' | 'merge',
  amount: string
): Promise<void> {
  const journal = new PaymentJournalInStore(
    doors.records('payment-journal'),
    vault,
    { id: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
    doors.signers
  );
  const [first, ...further] = notes;
  if (first === undefined)
    throw refusedBeforeSending(new Error('a step that spends no note is not written down. Nothing was sent.'));
  await journal.record(vault, {
    spent: { nonce: first.nonce, token: first.token, value: BigInt(first.value) },
    ...(further.length === 0
      ? {}
      : {
          further: further.map((n) => ({ nonce: n.nonce, token: n.token, value: BigInt(n.value) }))
        }),
    step,
    amount: BigInt(amount),
    attemptedAt: new Date().toISOString()
  });
}

type StepToSend = Parameters<typeof sendAStepOut>[2];

/** How one kind of step is handed over: the vault's own call, with what its record keeps told as it is sent. */
const sentAs =
  (doors: PayoutDoors, kind: 'payout' | 'merge', leaf?: string): StepToSend['send'] =>
  (vault, tx, kept) =>
    sentHere(doors.proving, leaf, async () => {
      let paid = false;
      const shown = async () => (paid = leaf !== undefined && (await lineHere(doors, vault, leaf))?.paid === true);
      await handedOver(doors.handOver, {
        tx,
        call: { kind, contract: vault, circuit: kind, account: doors.account },
        before: RECORDED_ALREADY,
        kept,
        shown: leaf === undefined ? ONLY_BY_ITS_IDENTIFIERS : shown
      });
      if (paid && leaf !== undefined) throw new PersonPaidAlready(vault, leaf);
    });

/** The step an earlier press kept, as it is sent again. */
const theStepAgain = (doors: PayoutDoors, p: PaymentInFlight): StepToSend => ({
  notes: [p.spent, ...(p.further ?? [])],
  amount: p.amount,
  kept: p.change,
  merge: p.merge === true,
  tx: p.transaction ?? '',
  send: sentAs(doors, p.merge === true ? 'merge' : 'payout', p.pays?.leaf),
  words: p.merge === true ? A_MERGE : A_PAYMENT
});

/** What one private payment is made from: the approved round and the person's line in it. */
interface OneLine {
  readonly order: PrivatePaymentOrderOnTheWire;
  readonly payment: PrivatePaymentOnTheWire;
}

/** One private payment built from exactly `chosen`, in that order, and handed over; proved where `proving` says. */
async function builtAndPaid(
  doors: PayoutDoors,
  vault: Hex,
  { order, payment }: OneLine,
  {
    chosen,
    chain: at,
    view,
    inPlaceOf
  }: {
    readonly chosen: readonly NoteOnTheWire[];
    readonly chain: OneBlock;
    readonly view: VaultChainView;
    readonly inPlaceOf?: StepOnItsWay;
  }
) {
  const [note, ...further] = chosen;
  if (note === undefined)
    throw refusedBeforeSending(
      new Error('no note was chosen for this payment, so nothing was built. Nothing was sent.')
    );
  const { withEvents, chain, secret } = await readyToSpend(doors, vault, view, chosen, A_PAYMENT.what, at);

  doors.progress?.(A_PAYMENT.building);
  const { payments: _all, ...round } = order;
  const { account, ...oneBlock } = chain;
  const proving = inPlaceOf === undefined ? (doors.proving ?? PROVED_HERE) : PROVED_HERE;
  const { built, provedAt } = await proving.proved({
    leaf: payment.leaf,
    secret: view.nonceCommitment,
    build: (prover, stop) =>
      doors.builder.payout(
        {
          vault,
          account,
          order: round,
          payment,
          note,
          events: withEvents[0]!.events,
          secret,
          ...(further.length === 0 ? {} : { further: withEvents.slice(1) }),
          chain: oneBlock,
          ...(prover === undefined ? {} : { prover })
        },
        stop
      ),
    checked: ({ spent }) => {
      if (spent === note.nonce) return;
      throw refusedBeforeSending(
        new Error(
          'the payment built spends a different note from the one chosen, so it was not sent. Nothing was sent.'
        )
      );
    },
    /* One in a kept step's place is written down already: the same notes and amount. */
    ...(inPlaceOf === undefined
      ? {
          writtenDown: async () => {
            doors.progress?.(A_PAYMENT.writing);
            await writtenDown(doors, vault, chosen, 'payment', payment.amount);
          }
        }
      : {})
  });
  return paidAs(
    doors,
    vault,
    {
      notes: chosen,
      amount: payment.amount,
      kept: built.change,
      merge: false,
      pays: { proposal: order.proposal, leaf: payment.leaf },
      tx: built.tx,
      provedAt,
      ...(inPlaceOf === undefined ? {} : { inItsPlace: true as const }),
      send: sentAs(doors, 'payout', payment.leaf),
      words: A_PAYMENT
    },
    inPlaceOf
  );
}

/** Whether a kept step is proved again: a server proved it, which may have been badly, and the person said this device. */
const provedAgainHere = (doors: PayoutDoors, { step }: StepOnItsWay): boolean =>
  step.provedAt !== undefined && doors.proving?.onThisDevice() === true;

/**
 * Proves again, on this device, a kept payment that a server had proved, from exactly its notes in the same order. The
 * kept transaction stays until the new proof is made.
 */
async function keptPaymentProvedHere(
  doors: PayoutDoors,
  vault: Hex,
  line: OneLine,
  again: StepOnItsWay,
  view: VaultChainView
) {
  refuseUnlessPayableNow((doors.now ?? (() => new Date()))(), line.order, line.payment);
  const chain = await chainAtOneBlockHere(doors, vault);
  await refuseWhenPaid(doors, vault, line.payment.leaf, chain);
  const { spent, further = [] } = again.step;
  const chosen = exactlyTheNotesNamed(await poolOf(doors).load(vault), [spent, ...further], A_PAYMENT.what);
  return builtAndPaid(doors, vault, line, { chosen, chain, view, inPlaceOf: again });
}

/**
 * Whether the person of the line `leaf` is paid. A payment found only by the change it left may be another person's, so
 * then the account is asked.
 */
const itsPersonIsPaid =
  (doors: PayoutDoors, vault: string, leaf: string) =>
  async (paid?: Pick<Awaited<ReturnType<typeof paidAs>>, 'seenAs'>): Promise<boolean> =>
    paid?.seenAs === 'its-own-transaction' || (await lineHere(doors, vault.toLowerCase() as Hex, leaf))?.paid === true;

/**
 * Pays one person privately from the company's vault against a round it approved, from exactly `notes` when given.
 * `seenAs` is `by-what-it-left` when only its change was found, which another payment of that amount also leaves.
 * @throws PersonPaidAlready when recorded as paid; NotProvedHere with no proof from the service and none asked for here
 */
export function payPrivatelyFromCompanyVault(
  doors: PayoutDoors,
  input: OneLine & { readonly notes?: readonly NoteOnTheWire[] }
): ReturnType<typeof paidAs> {
  const { leaf } = input.payment;
  return madeAgainHere(
    doors.proving,
    leaf,
    () => paidPrivately(doors, input),
    itsPersonIsPaid(doors, input.order.vault, leaf)
  );
}

async function paidPrivately(
  doors: PayoutDoors,
  input: OneLine & { readonly notes?: readonly NoteOnTheWire[] }
): ReturnType<typeof paidAs> {
  const { order, payment } = input;
  const vault = order.vault.toLowerCase() as Hex;
  if (payment.kind !== 'shielded') {
    throw refusedBeforeSending(
      new Error('this payment is not a private one, so it is not paid privately. Nothing was sent.')
    );
  }
  refuseUnlessPayableNow((doors.now ?? (() => new Date()))(), order, payment);
  const opened = await openedForAStepOut(doors, vault, { proposal: order.proposal, leaf: payment.leaf }, order);
  if (opened.again !== undefined) {
    if (opened.again.step.provedAt !== undefined) doors.proving?.takenUp(payment.leaf);
    return provedAgainHere(doors, opened.again)
      ? keptPaymentProvedHere(doors, vault, input, opened.again, opened.view)
      : paidAs(doors, vault, theStepAgain(doors, opened.again.step), opened.again);
  }
  const { view, pool } = opened;
  /* The payment is built on the very block that says its person is not paid. */
  const chain = await chainAtOneBlockHere(doors, vault);
  await refuseWhenPaid(doors, vault, payment.leaf, chain);

  doors.progress?.('choosing the notes');
  /* In place order: the first is the note the vault is offered, the rest go in the payment's further place. */
  const chosen =
    input.notes !== undefined
      ? exactlyTheNotesNamed(pool, input.notes, A_PAYMENT.what)
      : await doors.builder.notesForPayment({
          notes: pool.notes.map(wireOf),
          token: payment.token,
          amount: payment.amount
        });
  return builtAndPaid(doors, vault, input, { chosen, chain, view });
}

/**
 * Sends a step and says what it did. When the step was found only by the coin it left, no transaction is named, because
 * the coin may be another step's.
 */
async function paidAs(doors: PayoutDoors, vault: Hex, step: StepToSend, again?: StepOnItsWay) {
  const sent = await sendAStepOut(doors, vault, step, again);
  return {
    transactionHash: sent.own ? (sent.createdIn ?? '') : '',
    spent: step.notes[0]!.nonce,
    change: step.kept,
    seenAs: sent.own ? ('its-own-transaction' as const) : ('by-what-it-left' as const)
  };
}

/** Merges two to four of the vault's own notes, named by the run's plan, into one coin worth all of them, sent from
 * this device; nothing leaves the vault, and its record advances only once its own transaction shows it. */
export async function mergeNotesInCompanyVault(
  doors: PayoutDoors,
  input: { readonly vault: Hex; readonly notes: readonly NoteOnTheWire[] }
): Promise<{
  transactionHash: string;
  spent: readonly Hex[];
  kept: NoteOnTheWire;
  /** As a payment's: `by-what-it-left` when the send named no transaction and the merge was found by the coin it kept. */
  seenAs: 'its-own-transaction' | 'by-what-it-left';
}> {
  const vault = input.vault.toLowerCase() as Hex;
  if (input.notes.length < 2 || input.notes.length > STEP_LIMITS.mergeNotes) {
    throw refusedBeforeSending(
      new Error(`a merge takes two to ${STEP_LIMITS.mergeNotes} notes, so nothing was built. Nothing was sent.`)
    );
  }
  const opened = await openedForAStepOut(doors, vault, { merges: input.notes });
  if (opened.again !== undefined) return mergedAs(doors, vault, theStepAgain(doors, opened.again.step), opened.again);
  const { view, pool } = opened;
  const notes = exactlyTheNotesNamed(pool, input.notes, A_MERGE.what);
  if (notes.some((n) => lowerOf(n.token) !== lowerOf(notes[0]!.token))) {
    throw refusedBeforeSending(
      new Error('a merge combines notes of one token, and these are of more than one. Nothing was sent.')
    );
  }
  const { withEvents, chain, secret } = await readyToSpend(doors, vault, view, notes, A_MERGE.what);

  doors.progress?.(A_MERGE.building);
  const built = await doors.builder.mergeNotes({
    vault,
    notes: withEvents,
    secret,
    chain: {
      blockHash: chain.blockHash,
      vaultState: chain.vaultState,
      zswapState: chain.zswapState,
      parameters: chain.parameters,
      accountState: chain.accountState
    }
  });
  if (built.spent.length !== notes.length || built.spent.some((n, i) => lowerOf(n) !== lowerOf(notes[i]!.nonce))) {
    throw refusedBeforeSending(
      new Error('the merge built spends other notes than the ones named, so it was not sent. Nothing was sent.')
    );
  }

  doors.progress?.(A_MERGE.writing);
  await writtenDown(doors, vault, notes, 'merge', '0');
  return mergedAs(doors, vault, {
    notes,
    amount: '0',
    kept: built.kept,
    merge: true,
    tx: built.tx,
    send: sentAs(doors, 'merge'),
    words: A_MERGE
  });
}

/** A merge sent and what it kept. */
async function mergedAs(doors: PayoutDoors, vault: Hex, step: StepToSend, again?: StepOnItsWay) {
  const { kept } = step;
  if (kept === null)
    throw refusedBeforeSending(new Error('a merge keeps one coin, and this one names none. Nothing was sent.'));
  const { transactionHash, seenAs } = await paidAs(doors, vault, step, again);
  return { transactionHash, spent: step.notes.map((n) => n.nonce), kept, seenAs };
}

/**
 * Finishes the step this browser still keeps on its way: sends the same transaction again, sends the same payment
 * proved on this device, or finds how it ended. It never starts another step; the caller plans what is left of the leg.
 * @returns what it did when it was sent again; null when it was already over and nothing was sent.
 */
export async function keptStepEnded(
  doors: PayoutDoors,
  vault: Hex,
  kept: PaymentInFlight,
  order: PrivatePaymentOrderOnTheWire
): Promise<Awaited<ReturnType<typeof paidAs>> | null> {
  const view = await vaultThatPaysOut(doors, vault);
  const { pays } = kept;
  const itself: Pressed = pays === undefined ? { merges: [kept.spent, ...(kept.further ?? [])] } : pays;
  const leaf = pays?.leaf;
  const isPaid = itsPersonIsPaid(doors, vault, leaf ?? '');
  const again = await earlierStepSettled(doors, vault, itself, order);
  if (again === undefined) {
    if (leaf !== undefined && doors.proving?.holds(leaf) === true && (await isPaid())) doors.proving.landed(leaf);
    return null;
  }
  const payment = order.payments.find((p) => pays !== undefined && lowerOf(p.leaf) === lowerOf(pays.leaf));
  if (again.step.provedAt !== undefined && leaf !== undefined) doors.proving?.takenUp(leaf);
  const ended = () =>
    payment !== undefined && provedAgainHere(doors, again)
      ? keptPaymentProvedHere(doors, vault, { order, payment }, again, view)
      : paidAs(doors, vault, theStepAgain(doors, again.step), again);
  return madeAgainHere(doors.proving, leaf, ended, isPaid);
}

/**
 * Refuses while a step this browser sent earlier out of the vault may still land, saying which one and until when.
 * Ends quietly once nothing of it is on its way: what the vault holds is then read again.
 * @throws PaymentStillInFlight
 */
export async function nothingStillOnItsWay(
  doors: PayoutDoors,
  vault: Hex,
  order: PrivatePaymentOrderOnTheWire
): Promise<void> {
  const again = await earlierStepSettled(doors, vault, { merges: [] }, order);
  if (again !== undefined) throw new PaymentStillInFlight(vault, paymentLandsBy(again.step));
}

/* Why a step out did not end as sent is kept in its own file. */
export { MergeNotAsBuilt, MergeNotYetSeen, NotesMovedUnderAStep, StepOvertaken } from './vault-step-out-refused.js';
