/* A private payment out of a company's vault, and a merge of its notes, from a signer's own device; nothing that
 * opens a note leaves it, and the pool advances only once the chain shows the step. */
import type { Hex } from '../../../src/core/crypto.js';
import { STEP_LIMITS } from '../../../src/midnight/payment-plan.js';
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from '../../../src/midnight/private-payment-wire.js';
import { PaymentJournalInStore } from '../../../src/midnight/vault-journal.js';
import type { Note } from '../../../src/midnight/vault-notes.js';
import { SealedNotePool } from '../../../src/midnight/vault-pool.js';
import { handedOver, refusedBeforeSending } from './hand-over.js';
import { refuseUnlessPayableNow } from './payment-payable-now.js';
import type { EventOnTheWire, NoteOnTheWire } from './vault-builder.js';
import type { VaultChainView } from './vault-doors.js';
import { fundableOrThrow } from './vault-fundable-here.js';
import { vaultNotesHere } from './vault-notes-here.js';
import { type PayoutDoors, wireOf } from './vault-payment-in-flight.js';
import { settlePaymentInFlight } from './vault-payment-settled.js';
import { chainAtOneBlockHere } from './vault-read-here.js';
import { theSecretToSpend } from './vault-secret-to-spend.js';
import { A_MERGE, A_PAYMENT, NotesMovedUnderAStep } from './vault-step-out-refused.js';
import { eventsHere, heldOfANote, sendAStepOut } from './vault-step-out-sent.js';
import { lowerOf, NAMED_BY_NOTHING } from './vault-step-reads.js';
import type { PayoutChainOnTheWire } from './vault-worker-client.js';

/* The vault opened for a step out of it on this device: pinned and fundable as the chain shows it, any earlier step
 * from this browser settled, every note brought into its record, and its pool as the records then hold it. */
async function openedForAStepOut(
  doors: PayoutDoors,
  vault: Hex
): Promise<{ readonly view: VaultChainView; readonly pool: Awaited<ReturnType<SealedNotePool['load']>> }> {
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
  const view = answer.view;
  /* An earlier step from this browser is settled first: while it can still land, the record does not say which
   * notes are left, so none is chosen. */
  await settlePaymentInFlight(doors, vault, view);
  /* Then every note the vault holds is brought into its record, advisory here: what it cannot do it says, and the
   * step is planned only from the record as filed. */
  await vaultNotesHere(doors, vault, view);
  const pool = await new SealedNotePool(
    doors.records('pool'),
    { signerId: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
    doors.signers
  ).load(vault);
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

/* What a step out is built on, read here at the person's own indexer: its notes with their creating transactions
 * and events, one block's view of vault and account, and the vault's secret; nothing written down yet. */
async function readyToSpend(
  doors: PayoutDoors,
  vault: Hex,
  view: VaultChainView,
  notes: readonly NoteOnTheWire[],
  what: string
): Promise<{
  readonly withEvents: readonly { readonly note: NoteOnTheWire; readonly events: EventOnTheWire[] }[];
  readonly chain: PayoutChainOnTheWire & { readonly account: Hex };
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
  const chain = await chainAtOneBlockHere(doors, vault);

  /* The vault's secret, opened here before anything is written down: the vault refuses a coin made with any other,
   * and nothing is filed on the way. */
  const secret = await theSecretToSpend(doors, vault, view.state!);
  return { withEvents, chain, secret };
}

/* Written down once the step is built and checked, and this may not move below the send: a build the account
 * refuses, or one spending other notes than chosen, writes no line. */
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

/** Pays one person privately out of the company's vault against a round it approved, spending exactly the plan's
 * notes when named; the pool advances only on this payment's own transaction. */
export async function payPrivatelyFromCompanyVault(
  doors: PayoutDoors,
  input: {
    readonly order: PrivatePaymentOrderOnTheWire;
    readonly payment: PrivatePaymentOnTheWire;
    readonly notes?: readonly NoteOnTheWire[];
  }
): Promise<{
  txRef: string;
  transactionHash: string;
  spent: Hex;
  change: NoteOnTheWire | null;
  /** `its-own-transaction` when its own transaction was read and judged, `by-what-it-left` when it was found by its
   * change, which another equal payment from the same note also leaves: only the run says who was paid. */
  seenAs: 'its-own-transaction' | 'by-what-it-left';
}> {
  const { order, payment } = input;
  const vault = order.vault.toLowerCase() as Hex;
  if (payment.kind !== 'shielded') {
    throw refusedBeforeSending(
      new Error('this payment is not a private one, so it is not paid privately. Nothing was sent.')
    );
  }
  refuseUnlessPayableNow((doors.now ?? (() => new Date()))(), order, payment);
  const { view, pool } = await openedForAStepOut(doors, vault);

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
  const [note, ...further] = chosen;
  if (note === undefined)
    throw refusedBeforeSending(
      new Error('no note was chosen for this payment, so nothing was built. Nothing was sent.')
    );
  const { withEvents, chain, secret } = await readyToSpend(doors, vault, view, chosen, A_PAYMENT.what);

  doors.progress?.(A_PAYMENT.building);
  const { payments: _all, ...round } = order;
  const built = await doors.builder.payout({
    vault,
    account: chain.account,
    order: round,
    payment,
    note,
    events: withEvents[0]!.events,
    secret,
    ...(further.length === 0 ? {} : { further: withEvents.slice(1) }),
    chain: {
      blockHash: chain.blockHash,
      vaultState: chain.vaultState,
      zswapState: chain.zswapState,
      parameters: chain.parameters,
      accountState: chain.accountState
    }
  });
  if (built.spent !== note.nonce) {
    throw refusedBeforeSending(
      new Error('the payment built spends a different note from the one chosen, so it was not sent. Nothing was sent.')
    );
  }

  doors.progress?.(A_PAYMENT.writing);
  await writtenDown(doors, vault, chosen, 'payment', payment.amount);
  const sent = await sendAStepOut(doors, vault, {
    notes: chosen,
    amount: payment.amount,
    kept: built.change,
    merge: false,
    tx: built.tx,
    send: (v, tx) =>
      handedOver(doors.handOver, {
        tx,
        call: { kind: 'payout', contract: v, circuit: 'payout', account: doors.account },
        viaService: () => doors.service.payout(v, tx),
        after: async () => NAMED_BY_NOTHING
      }),
    words: A_PAYMENT
  });
  /* A transaction found by what the payment left may be another payment's, so it is not named as this one's. */
  return {
    txRef: sent.txRef,
    transactionHash: sent.hash === null ? '' : (sent.createdIn ?? ''),
    spent: note.nonce as Hex,
    change: built.change,
    seenAs: sent.hash === null ? 'by-what-it-left' : 'its-own-transaction'
  };
}

/** Merges two to four of the vault's own notes, named by the run's plan, into one coin worth all of them, sent from
 * this device; nothing leaves the vault, and its record advances only once its own transaction shows it. */
export async function mergeNotesInCompanyVault(
  doors: PayoutDoors,
  input: { readonly vault: Hex; readonly notes: readonly NoteOnTheWire[] }
): Promise<{
  txRef: string;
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
  const { view, pool } = await openedForAStepOut(doors, vault);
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
  const sent = await sendAStepOut(doors, vault, {
    notes,
    amount: '0',
    kept: built.kept,
    merge: true,
    tx: built.tx,
    send: (v, tx) =>
      handedOver(doors.handOver, {
        tx,
        call: { kind: 'merge', contract: v, circuit: 'merge', account: doors.account },
        viaService: () => doors.service.merge(v, tx),
        after: async () => NAMED_BY_NOTHING
      }),
    words: A_MERGE
  });
  return {
    txRef: sent.txRef,
    transactionHash: sent.hash === null ? '' : (sent.createdIn ?? ''),
    spent: notes.map((n) => n.nonce as Hex),
    kept: built.kept,
    seenAs: sent.hash === null ? 'by-what-it-left' : 'its-own-transaction'
  };
}

/* Why a step out did not end as sent is kept in its own file. */
export { MergeNotAsBuilt, MergeNotYetSeen, NotesMovedUnderAStep, StepOvertaken } from './vault-step-out-refused.js';
