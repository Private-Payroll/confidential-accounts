/**
 * Settles a payment kept on this device: found on the chain as its own or as overtaken by another step, and the
 * vault's record of notes advanced for it.
 */
import { bare, type Hex } from 'vaults-core/core/crypto.js';
import { canNoLongerLand } from 'vaults-core/midnight/intent-lifetime.js';
import { attemptKey, PaymentJournalInStore, stepOfLine } from 'vaults-core/midnight/vault-journal.js';
import { isALostPoolRace } from 'vaults-core/midnight/vault-pool.js';

import type { Kept } from './in-flight-on-this-device.js';
import { lineHere } from './line-paid-here.js';
import { ownCallOnChain, type OwnCallSeen } from './own-call-on-chain.js';
import type { NoteOnTheWire } from './vault-builder.js';
import type { VaultChainView } from './vault-doors.js';
import { vaultNotesHere } from './vault-notes-here.js';
import {
  A_MERGE_CALL,
  A_PAYOUT,
  noteOf,
  type PaymentInFlight,
  paymentLandsBy,
  type PaymentSettled,
  type PaymentSettlingDoors,
  PaymentStillInFlight,
  wireOf
} from './vault-payment-in-flight.js';
import { poolOf } from './vault-record-opened.js';
import { keptOnTheChainUnder, secretsToTry } from './vault-secret-to-spend.js';
import { coinOnTheWire, creatingTransactionOfOutput, lowerOf, notesAtABlockHere } from './vault-step-reads.js';

/**
 * Advances the vault's record for one payment against the record as it stands at each attempt: its spent notes go and
 * its change is added under the transaction that made it. A record holding only some of its notes is refused.
 */
export async function recordPayment(
  doors: PaymentSettlingDoors,
  vault: Hex,
  spent: Hex,
  further: readonly Hex[],
  amount: string,
  change: NoteOnTheWire | null,
  createdIn: Hex | null
): Promise<void> {
  const pool = poolOf(doors);
  const ATTEMPTS = 5;
  for (let attempt = 1; ; attempt += 1) {
    const now = await pool.load(vault);
    /* Written already only when the record holds none of the notes it spent; some and not others is refused below. */
    const spentHere = [spent, ...further].map(lowerOf);
    if (!now.notes.some((n) => spentHere.includes(n.nonce.toLowerCase()))) return;
    const next = await doors.builder.afterPayment({
      notes: now.notes.map(wireOf),
      spent,
      ...(further.length === 0 ? {} : { further }),
      amount,
      change,
      createdIn
    });
    try {
      await pool.save(vault, { notes: next.map(noteOf) }, now.readAt);
      return;
    } catch (cause) {
      if (!isALostPoolRace(cause) || attempt === ATTEMPTS) throw cause;
    }
  }
}

/** What the chain says of a payment's own transaction, or `unnamed` when the record names none. */
type OwnPaymentSeen = OwnCallSeen | { readonly of: 'unnamed' };

/**
 * Looks for a step's own transaction on the chain, at the wallet's indexer by the identifiers the record kept, which any
 * fee added to it leaves as they were.
 */
export async function ownPaymentOnChain(
  doors: PaymentSettlingDoors,
  vault: Hex,
  p: PaymentInFlight
): Promise<OwnPaymentSeen> {
  if (!Array.isArray(p.identifiers) || p.identifiers.length === 0 || typeof p.transaction !== 'string')
    return { of: 'unnamed' };
  return ownCallOnChain(doors, vault, {
    transaction: p.transaction,
    entryPoints: p.merge === true ? [A_MERGE_CALL] : A_PAYOUT
  });
}

/**
 * The step by another device that spent one of this payment's notes and landed, so this payment never can. Believed
 * only when its coin is on the chain, every note it names has gone, and this payment's own change is not there.
 */
async function overtakenBy(
  doors: PaymentSettlingDoors,
  vault: Hex,
  p: PaymentInFlight,
  onChain: ReadonlySet<string>,
  until: number,
  notLanded: boolean,
  state?: string
): Promise<{
  readonly spent: Hex;
  readonly further: readonly Hex[];
  readonly amount: string;
  readonly kept: NoteOnTheWire;
  readonly createdIn: Hex;
} | null> {
  const mine = [p.spent, ...(p.further ?? [])].map((n) => lowerOf(n.nonce));
  const asCoin = (n: { readonly nonce: Hex; readonly token: Hex; readonly value: string }) => ({
    nonce: n.nonce,
    token: n.token,
    value: BigInt(n.value)
  });
  const thisPayment = attemptKey({
    spent: asCoin(p.spent),
    ...(p.further === undefined || p.further.length === 0 ? {} : { further: p.further.map(asCoin) }),
    amount: BigInt(p.amount),
    ...(p.merge === true ? { merge: true } : {})
  });
  const heldOf = async (coin: NoteOnTheWire): Promise<string> =>
    lowerOf((await doors.builder.commitments({ vault, coin })).held);
  /*
   * When this payment's own change is on the chain, this payment landed, whatever the journal says. A merged or change
   * coin is named after the first note spent alone, so another line can seem to match.
   */
  if (p.change !== null && onChain.has(await heldOf(p.change))) return null;
  const journal = new PaymentJournalInStore(
    doors.records('payment-journal'),
    vault,
    { id: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
    doors.signers
  );
  const { attempts } = await journal.open();
  let secrets: Hex[] | null = null;
  for (const a of attempts) {
    const notes = [a.spent, ...(a.further ?? [])];
    if (!notes.some((n) => mine.includes(lowerOf(n.nonce)))) continue;
    /*
     * This payment left no change to look for. Until it is known not to have landed, another step is believed only when
     * its coin was made from one of this payment's own notes.
     */
    if (p.change === null && !notLanded && !mine.includes(lowerOf(a.spent.nonce))) continue;
    /* A line identical to this payment's is this payment: the same notes and amount make the same change. */
    if (attemptKey(stepOfLine(a)) === thisPayment) continue;
    /* A step that landed spent every note it names: one the chain still holds says this line is not the one that landed. */
    let allGone = true;
    for (const n of notes) if (onChain.has(await heldOf(coinOnTheWire(n)))) allGone = false;
    if (!allGone) continue;
    /* Under every secret the vault may have held when the step was made, the records' and this signer's copy on the chain. */
    secrets ??= await secretsToTry(doors, vault, state);
    const made = await keptOnTheChainUnder(
      doors,
      vault,
      secrets,
      {
        spent: coinOnTheWire(a.spent),
        ...(a.further === undefined ? {} : { further: a.further.map(coinOnTheWire) }),
        amount: a.amount.toString(),
        ...(a.step === 'merge' ? { merge: true } : {})
      },
      onChain
    );
    if (made === null) continue;
    const { kept, output } = made;
    const found = await creatingTransactionOfOutput(
      doors,
      vault,
      output,
      "the coin of the step that spent this payment's note"
    );
    if (found.state !== 'found') {
      throw new PaymentStillInFlight(
        vault,
        until,
        "a step that spent the note it would spend has landed, and the transfer that made that step's coin cannot be read yet",
        { unread: true }
      );
    }
    return {
      spent: a.spent.nonce,
      further: (a.further ?? []).map((n) => n.nonce),
      amount: a.amount.toString(),
      kept,
      createdIn: found.createdIn
    };
  }
  return null;
}

/**
 * Records the step that overtook this payment as the chain holds it, never as this payment. True when there was one.
 * `notLanded` is as `overtakenBy` takes it.
 */
export async function recordedIfOvertaken(
  doors: PaymentSettlingDoors,
  vault: Hex,
  p: PaymentInFlight,
  onChain: ReadonlySet<string>,
  until: number,
  notLanded: boolean,
  state?: string
): Promise<boolean> {
  const overtaken = await overtakenBy(doors, vault, p, onChain, until, notLanded, state);
  if (overtaken === null) return false;
  await recordPayment(
    doors,
    vault,
    overtaken.spent,
    overtaken.further,
    overtaken.amount,
    overtaken.kept,
    overtaken.createdIn
  );
  return true;
}

/**
 * A payment kept on this device that kept no change, settled: it landed only when every note it spent has left the
 * chain and its own transaction is there.
 */
async function settledWithNoChange(
  doors: PaymentSettlingDoors,
  vault: Hex,
  p: NonNullable<Awaited<ReturnType<PaymentSettlingDoors['inFlight']['get']>>>,
  {
    notes,
    state,
    onChain,
    until,
    past,
    forget
  }: {
    readonly notes: readonly string[];
    readonly state: VaultChainView['state'];
    readonly onChain: Set<string>;
    readonly until: number;
    readonly past: boolean;
    readonly forget: () => Promise<unknown>;
  }
): Promise<PaymentSettled> {
  /* A payment that kept no change landed only when every note it spent has left: they leave in one transaction. */
  for (const n of p.further ?? []) {
    const { held: heldFurther } = await doors.builder.commitments({ vault, coin: n });
    if (!notes.some((x) => x.toLowerCase() === heldFurther.toLowerCase())) continue;
    if (past) {
      await forget();
      return { state: 'never-landed' };
    }
    throw new PaymentStillInFlight(vault, until, 'a note it spends is still held on the chain');
  }
  /* Only its own transaction says it landed. */
  const own = await ownPaymentOnChain(doors, vault, p);
  if (own.of === 'landed') {
    await recordPayment(
      doors,
      vault,
      p.spent.nonce,
      (p.further ?? []).map((n) => n.nonce),
      p.amount,
      null,
      null
    );
    await forget();
    return { state: 'recorded', createdIn: null };
  }
  /* An indexer that could not be asked is not an answer: never landed only on a clean look past the window. */
  const notLanded = own.of === 'refused' || (own.of === 'not-seen' && past);
  if (notLanded) {
    if (await recordedIfOvertaken(doors, vault, p, onChain, until, true, state)) {
      await forget();
      return { state: 'overtaken' };
    }
    await forget();
    return { state: 'never-landed' };
  }
  if ((own.of === 'unnamed' || own.of === 'not-known') && past) {
    await forget();
    return { state: 'not-matched' };
  }
  throw new PaymentStillInFlight(
    vault,
    until,
    own.of === 'cannot' || own.of === 'not-known'
      ? own.why
      : own.of === 'unnamed'
        ? "this browser's record of it does not name its own transaction, and the chain no longer holds the note it spent"
        : 'the chain has not shown its own transaction yet',
    { unread: own.of === 'cannot' }
  );
}

/**
 * Whether the chain took a kept step and refused what it does, for a step whose notes the vault still held when read.
 * Held, and never sent again, where its own transaction landed since or the chain could not be asked.
 */
async function refusedByTheChain(
  doors: PaymentSettlingDoors,
  vault: Hex,
  p: PaymentInFlight,
  until: number
): Promise<boolean> {
  const own = await ownPaymentOnChain(doors, vault, p);
  if (own.of === 'refused') return true;
  if (own.of === 'landed') {
    throw new PaymentStillInFlight(vault, until, 'it has just landed, and the vault is not read past it yet');
  }
  if (own.of === 'cannot') throw new PaymentStillInFlight(vault, until, own.why, { unread: true });
  return false;
}

/**
 * Whether a kept payment can never land because another paid its person, both read at one block. It is over when the
 * vault still holds all its notes; with one gone, only once the vault's record matches what the chain holds.
 */
async function paidByAnother(doors: PaymentSettlingDoors, vault: Hex, p: PaymentInFlight): Promise<boolean> {
  const line = p.pays === undefined ? null : await lineHere(doors, vault, p.pays.leaf);
  if (line?.paid !== true) return false;
  const onChain = new Set(line.notes.map(lowerOf));
  let everyNoteHeld = true;
  for (const coin of [p.spent, ...(p.further ?? [])])
    if (!onChain.has(lowerOf((await doors.builder.commitments({ vault, coin })).held))) everyNoteHeld = false;
  if (everyNoteHeld) return true;
  /* Its own change, or its own transaction, says it is this one that landed: that is settled by what the chain shows. */
  if (p.change === null) {
    const own = await ownPaymentOnChain(doors, vault, p);
    if (own.of === 'landed' || own.of === 'cannot') return false;
  } else {
    const { output, held } = await doors.builder.commitments({ vault, coin: p.change });
    const [seen] = await Promise.allSettled([notesAtABlockHere(doors, vault)]);
    if (seen.status === 'rejected' || onChain.has(lowerOf(held))) return false;
    if ((seen.value.everCreated ?? []).some((c) => bare(c) === bare(output))) return false;
  }
  const { of } = await vaultNotesHere(doors, vault);
  return of === 'as-filed' || of === 'filed';
}

/**
 * Settles a payment this browser sent and has not yet recorded, by what the chain shows: landed, overtaken by another
 * step, never landed, or its person paid by another payment. Nothing is recorded that the chain does not show.
 */
export async function settlePaymentInFlight(doors: PaymentSettlingDoors, vault: Hex): Promise<PaymentSettled> {
  const p = await doors.inFlight.get(vault);
  if (p === null) return { state: 'none' };
  try {
    return await settledByTheChain(doors, vault, p);
  } catch (e) {
    if (!(e instanceof PaymentStillInFlight)) throw e;
    if (!(await paidByAnother(doors, vault, p))) {
      /* Whatever stops the act now, a service that proved this payment may still send it, unless its person is seen paid. */
      if (doors.proving !== undefined && p.provedAt !== undefined && p.pays !== undefined)
        if ((await lineHere(doors, vault, p.pays.leaf))?.paid !== true) doors.proving.takenUp(p.pays.leaf);
      throw e;
    }
    await doors.inFlight.forget(vault, p.claim).catch(() => {
      /* the next look settles it again */
    });
    return { state: 'paid-otherwise' };
  }
}

/** What the chain shows of a kept payment itself. @throws PaymentStillInFlight while it may still land */
async function settledByTheChain(
  doors: PaymentSettlingDoors,
  vault: Hex,
  p: Kept<PaymentInFlight>
): Promise<PaymentSettled> {
  const forget = () =>
    doors.inFlight.forget(vault, p.claim).catch(() => {
      /* the next look settles it again */
    });
  const pool = poolOf(doors);
  if (!(await pool.load(vault)).notes.some((n) => n.nonce.toLowerCase() === p.spent.nonce.toLowerCase())) {
    await forget();
    return { state: 'already-recorded' };
  }
  /* The notes and the time are one block's, so a block past its end that still shows its notes says it never lands. */
  const [read] = await Promise.allSettled([notesAtABlockHere(doors, vault)]);
  const seen = read.status === 'fulfilled' ? read.value : undefined;
  const until = paymentLandsBy(p);
  /* Only a view that read the vault's notes can say the note it spent has left. */
  if (seen?.onChain !== true || !Array.isArray(seen.notes) || seen.blockTime === undefined) {
    throw new PaymentStillInFlight(vault, until, "the vault's notes could not be read just now", { unread: true });
  }
  const { blockTime } = seen;
  const past = p.timeToLive === undefined ? blockTime > until : canNoLongerLand(p.timeToLive, blockTime);
  const { held } = await doors.builder.commitments({ vault, coin: p.spent });
  if (seen.notes.some((n) => n.toLowerCase() === held.toLowerCase())) {
    if (past || (await refusedByTheChain(doors, vault, p, until))) {
      await forget();
      return { state: 'never-landed' };
    }
    throw new PaymentStillInFlight(vault, until, undefined, { mayGoAgain: { step: p, blockTime } });
  }
  const onChain = new Set(seen.notes.map(lowerOf));
  if (await recordedIfOvertaken(doors, vault, p, onChain, until, false, seen.state)) {
    await forget();
    return { state: 'overtaken' };
  }
  if (p.change === null)
    return settledWithNoChange(doors, vault, p, { notes: seen.notes, state: seen.state, onChain, until, past, forget });
  const { output, held: heldChange } = await doors.builder.commitments({ vault, coin: p.change });
  const found = await creatingTransactionOfOutput(doors, vault, output, "this payment's change");
  if (found.state === 'found') {
    await recordPayment(
      doors,
      vault,
      p.spent.nonce,
      (p.further ?? []).map((n) => n.nonce),
      p.amount,
      p.change,
      found.createdIn
    );
    await forget();
    return { state: 'recorded', createdIn: found.createdIn };
  }
  /* The vault's history listing no transaction for the change is believed only when this device's own read holds it nowhere either. */
  const changeOnChain =
    (seen.notes ?? []).some((n) => bare(n) === bare(heldChange)) ||
    (seen.everCreated ?? []).some((c) => bare(c) === bare(output));
  const listedNowhere = found.state === 'not-yet' && found.listed === 'none';
  if (listedNowhere && past && !changeOnChain) {
    await forget();
    return { state: 'spent-elsewhere' };
  }
  /* A change the chain shows and the vault worker will not name, past its time to live, is let go so payments go on;
     a payment spending that note says the record must be rebuilt. */
  if (found.state === 'unknown' && past) {
    await forget();
    return { state: 'not-matched' };
  }
  /*
   * The refusal names a time only when waiting until then settles it. It does not while a read is still missing, or
   * while the chain holds the change.
   */
  throw new PaymentStillInFlight(
    vault,
    until,
    found.state === 'unknown'
      ? found.why
      : 'the chain no longer holds the note it spent, and the transfer that made its change cannot be read yet',
    { unread: found.state !== 'unknown' && (!listedNowhere || changeOnChain) }
  );
}
